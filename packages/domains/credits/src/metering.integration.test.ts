import { Credits } from "./service";
import { Metering } from "./metering";
import { Database, connect, dbLayer } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { assert,expect,it } from "vitest";
const live=Metering.Live.pipe(Layer.provideMerge(Credits.Live));
const execute=<A,E>(tenantId:string,program:Effect.Effect<A,E,Metering|Credits>,database=dbLayer(env.CONTROL_DB,env.SHARD_0,tenantId))=>Effect.runPromise(program.pipe(Effect.provide(live.pipe(Layer.provide(database)))));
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
 await execute(tenant,Metering.use(s=>s.approve({jobId:job,id:request.id,expectedRevision:0,newBudgetCredits:30,actorId:"admin"})));
 await execute(tenant,Metering.use(s=>s.approve({jobId:job,id:request.id,expectedRevision:0,newBudgetCredits:30,actorId:"admin"})));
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
 await execute(tenant,Metering.use(s=>s.reconcile({jobId:job,actionId:"paid",actualCredits:5,evidence:"provider-invoice-verified",actorId:"admin"})));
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
/** Pays for one call out of the job's budget. */
const spend = (tenant: string, job: string, credits: number, providerCostUsd: string) =>
  execute(
    tenant,
    Metering.use((s) =>
      Effect.gen(function* () {
        yield* s.allocate(job, "call", "model", credits);
        const { claimToken } = yield* s.claim(job, "call");
        yield* s.record(job, "call", claimToken, {
          credits,
          providerCostUsd,
          providerReference: "call",
          result: {},
        });
      }),
    ),
  );
/** The database, except that its second batch loses the connection: before or after it is saved. */
const interrupted = (tenantId: string, isSaved: boolean) => {
  let batches = 0;
  const watch = <Client extends object>(client: Client) =>
    new Proxy(client, {
      get: (target, property) => {
        const member = Reflect.get(target, property);
        if (typeof member !== "function") return member;
        if (property !== "batch") return member.bind(target);
        return async (...statements: never[]) => {
          if (++batches !== 2) return member.call(target, ...statements);
          if (isSaved) await member.call(target, ...statements);
          throw new Error("Connection lost");
        };
      },
    });
  return Layer.succeed(Database, {
    tenantId,
    control: env.CONTROL_DB,
    controlClient: connect(env.CONTROL_DB),
    tenant: watch(env.SHARD_0),
    tenantClient: watch(connect(env.SHARD_0)),
  });
};
const interruptions = [
  { name: "before the database saved it", isSaved: false },
  { name: "after the database saved it", isSaved: true },
];
it.each(interruptions)("opens a budget again that was interrupted $name", async ({ isSaved }) => {
  const tenant = crypto.randomUUID(), job = crypto.randomUUID();
  const deadlineAt = Date.now() + 60000;
  const open = Metering.use((s) => s.open(job, 40, policy, deadlineAt));
  await execute(tenant, Credits.use((s) => s.grant("seed", 100)));

  await expect(execute(tenant, open, interrupted(tenant, isSaved))).rejects.toMatchObject({
    cause: { message: "Connection lost" },
  });
  await execute(tenant, open);

  await spend(tenant, job, 25, "0.25");
  await execute(tenant, Metering.use((s) => s.close(job)));
  expect((await execute(tenant, Credits.use((s) => s.account()))).balance).toBe(75);
});
it.each(interruptions)("approves an increase again that was interrupted $name", async ({ isSaved }) => {
  const tenant = crypto.randomUUID(), job = crypto.randomUUID();
  await execute(tenant, Credits.use((s) => s.grant("seed", 100)));
  await execute(tenant, Metering.use((s) => s.open(job, 10, policy, Date.now() + 60000)));
  const { id } = await execute(tenant, Metering.use((s) => s.requestIncrease(job, 40)));
  const approve = Metering.use((s) =>
    s.approve({
      jobId: job,
      id,
      expectedRevision: 0,
      newBudgetCredits: 40,
      actorId: "admin",
    }),
  );

  await expect(execute(tenant, approve, interrupted(tenant, isSaved))).rejects.toMatchObject({
    cause: { message: "Connection lost" },
  });
  await execute(tenant, approve);

  await spend(tenant, job, 25, "0.25");
  await execute(tenant, Metering.use((s) => s.close(job)));
  expect((await execute(tenant, Credits.use((s) => s.account()))).balance).toBe(75);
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
