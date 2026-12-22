import { Credits } from "./service";
import { Metering } from "./metering";
import { dbLayer } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { assert,expect,it } from "vitest";
const live=Metering.Live.pipe(Layer.provideMerge(Credits.Live));
const execute=<A,E>(tenantId:string,program:Effect.Effect<A,E,Metering|Credits>)=>Effect.runPromise(program.pipe(Effect.provide(live.pipe(Layer.provide(dbLayer(env.CONTROL_DB,env.SHARD_0,tenantId))))));
const policy={id:"test-v1",creditsPerUsd:"100",markupBasisPoints:10000};
it("allocates atomically, records actual usage once and charges incurred usage on failed runs",async()=>{
 const tenant=crypto.randomUUID(),job=crypto.randomUUID();
 await execute(tenant,Credits.use(s=>s.grant("seed",100)));
 await execute(tenant,Metering.use(s=>s.open(job,40,policy,Date.now()+60000)));
 const results=await Promise.all(Array.from({length:10},(_,i)=>execute(tenant,Metering.use(s=>s.allocate(job,String(i),"model",10)))));
 expect(results.filter(r=>r!==null)).toHaveLength(4);
 const allocated=results.find(result=>result!==null);
 assert.exists(allocated);
 const actionId=allocated.actionId;
 const action=await execute(tenant,Metering.use(s=>s.claim(job,actionId)));
 await execute(tenant,Metering.use(s=>s.record(job,actionId,action.claimToken,{credits:7,providerReference:"call-0",providerCostUsd:"0.07",result:{ok:true}})));
 await execute(tenant,Metering.use(s=>s.record(job,actionId,action.claimToken,{credits:7,providerReference:"call-0",providerCostUsd:"0.07",result:{ok:true}})));
 await expect(execute(tenant,Metering.use(s=>s.record(job,actionId,action.claimToken,{credits:8,providerReference:"call-0",providerCostUsd:"0.08",result:{ok:true}})))).rejects.toThrow();
 await execute(tenant,Metering.use(s=>s.close(job)));
 expect((await execute(tenant,Credits.use(s=>s.account()))).balance).toBe(93);
 expect((await execute(tenant,Credits.use(s=>s.usagePage()))).items.filter(u=>u.amount===7)).toHaveLength(1);
});
it("requires a funded, revision-checked approval and isolates tenant budgets",async()=>{
 const tenant=crypto.randomUUID(),job=crypto.randomUUID();await execute(tenant,Credits.use(s=>s.grant("seed",100)));
 await execute(tenant,Metering.use(s=>s.open(job,10,policy,Date.now()+60000)));
 const request=await execute(tenant,Metering.use(s=>s.requestIncrease(job,30)));
 await execute(tenant,Metering.use(s=>s.approve(job,request.id,0,30,"admin")));
 await execute(tenant,Metering.use(s=>s.approve(job,request.id,0,30,"admin")));
 expect((await execute(tenant,Metering.use(s=>s.get(job)))).limitCredits).toBe(30);
 expect((await execute(tenant,Credits.use(s=>s.account()))).balance).toBe(70);
 await expect(execute(crypto.randomUUID(),Metering.use(s=>s.get(job)))).rejects.toThrow();
 await execute(tenant,Metering.use(s=>s.close(job)));
 expect((await execute(tenant,Credits.use(s=>s.account()))).balance).toBe(100);
});
it("holds uncertain provider calls for reconciliation instead of refunding or replaying them",async()=>{
 const tenant=crypto.randomUUID(),job=crypto.randomUUID();await execute(tenant,Credits.use(s=>s.grant("seed",100)));await execute(tenant,Metering.use(s=>s.open(job,20,policy,Date.now()+60000)));
 await execute(tenant,Metering.use(s=>s.allocate(job,"paid","model",20)));await execute(tenant,Metering.use(s=>s.claim(job,"paid")));
 await expect(execute(tenant,Metering.use(s=>s.claim(job,"paid")))).rejects.toThrow();
 expect((await execute(tenant,Metering.use(s=>s.close(job)))).status).toBe("reconciliation");
 expect((await execute(tenant,Credits.use(s=>s.account()))).balance).toBe(80);
 await execute(tenant,Metering.use(s=>s.reconcile(job,"paid",5,"provider-invoice-verified","admin")));
 await execute(tenant,Metering.use(s=>s.close(job)));
 expect((await execute(tenant,Credits.use(s=>s.account()))).balance).toBe(95);
});
it("keeps a budget active when an already-recorded action is reported uncertain",async()=>{
 // A client whose record response was lost marks the call uncertain on retry. Nothing is
 // left to reconcile, so the budget must not move to reconciliation, where reconcile refuses
 // the recorded action and nothing ever reactivates it.
 const tenant=crypto.randomUUID(),job=crypto.randomUUID();await execute(tenant,Credits.use(s=>s.grant("seed",100)));await execute(tenant,Metering.use(s=>s.open(job,20,policy,Date.now()+60000)));
 await execute(tenant,Metering.use(s=>s.allocate(job,"done","model",5)));const claim=await execute(tenant,Metering.use(s=>s.claim(job,"done")));
 await execute(tenant,Metering.use(s=>s.record(job,"done",claim.claimToken,{credits:5,providerReference:"call-done",providerCostUsd:"0.05",result:{ok:true}})));
 await execute(tenant,Metering.use(s=>s.uncertain(job,"done")));
 expect((await execute(tenant,Metering.use(s=>s.get(job)))).status).toBe("active");
});
it("applies markup once to exact aggregate provider cost and rounds only at job settlement",async()=>{
 const tenant=crypto.randomUUID(),job=crypto.randomUUID();const pricing={id:"fractional",creditsPerUsd:"1000",markupBasisPoints:12000};
 await execute(tenant,Credits.use(s=>s.grant("seed",100)));await execute(tenant,Metering.use(s=>s.open(job,20,pricing,Date.now()+60000)));
 for(let index=0;index<10;index++){
  const id=String(index);await execute(tenant,Metering.use(s=>s.allocate(job,id,"tiny-call",1)));const claim=await execute(tenant,Metering.use(s=>s.claim(job,id)));
  await execute(tenant,Metering.use(s=>s.record(job,id,claim.claimToken,{credits:1,providerCostUsd:"0.0001",providerReference:id,result:{ok:true}})));
 }
  expect((await execute(tenant,Metering.use(s=>s.close(job)))).spentCredits).toBe(2);
  expect((await execute(tenant,Credits.use(s=>s.account()))).balance).toBe(98);
});
it("releases the reserved increase credits if the approval batch fails", async () => {
  const tenant = crypto.randomUUID(),
    job = crypto.randomUUID();
  await execute(tenant, Credits.use((s) => s.grant("seed", 100)));
  await execute(
    tenant,
    Metering.use((s) => s.open(job, 10, policy, Date.now() + 60000)),
  );
  const req = await execute(
    tenant,
    Metering.use((s) => s.requestIncrease(job, 30)),
  );
  expect((await execute(tenant, Credits.use((s) => s.account()))).balance).toBe(90);

  // Inject a tenant binding whose batch fails AFTER credits.reserve succeeds.
  let batchCalls = 0;
  const flakyTenant = new Proxy(env.SHARD_0, {
    get: (shard, property) => {
      const member = Reflect.get(shard, property);
      if (typeof member !== "function") return member;
      return property === "batch"
        ? (statements: Parameters<typeof shard.batch>[0]) =>
            ++batchCalls === 2
              ? Promise.reject(new Error("simulated approval batch failure"))
              : shard.batch(statements)
        : member.bind(shard);
    },
  });
  const flakyLayer = Metering.Live.pipe(
    Layer.provideMerge(Credits.Live),
    Layer.provide(dbLayer(env.CONTROL_DB, flakyTenant, tenant)),
  );
  await expect(
    Effect.runPromise(
      Metering.use((s) => s.approve(job, req.id, 0, 30, "admin")).pipe(
        Effect.provide(flakyLayer),
      ),
    ),
  ).rejects.toThrow();

  // Balance must be restored to 90 and the increase reservation must be released (not orphaned as held).
  expect((await execute(tenant, Credits.use((s) => s.account()))).balance).toBe(90);
  const held = await env.SHARD_0.prepare(
    "SELECT id FROM credit_reservations WHERE tenant_id = ? AND state = 'held'",
  )
    .bind(tenant)
    .all<{ id: string }>();
  expect(held.results.map((r) => r.id)).toEqual([job]);
});
it("shows every action of a job, however many there are", async () => {
  const tenant = crypto.randomUUID();
  const job = crypto.randomUUID();
  await execute(tenant, Credits.use((s) => s.grant("seed", 200)));
  const actions = await execute(
    tenant,
    Metering.use((s) =>
      Effect.gen(function* () {
        yield* s.open(job, 150, policy, Date.now() + 60000);
        for (let i = 0; i < 120; i++) yield* s.allocate(job, String(i), "model", 1);
        return yield* s.publicActions(job);
      }),
    ),
  );
  expect(actions).toHaveLength(120);
});
