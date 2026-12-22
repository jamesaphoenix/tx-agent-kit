import { dispatchNative, type DispatchConfig } from "./dispatch";
import { beforeAll, afterAll, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
let temporal: TestWorkflowEnvironment;
beforeAll(async () => {
  temporal = await TestWorkflowEnvironment.createLocal();
});
afterAll(async () => {
  await temporal?.teardown();
});
for (const target of ["rendering", "agent-runtime"] as const)
  it(`runs the ${target} smoke workflow on its own queue`, async () => {
    const worker = await Worker.create({
      connection: temporal.nativeConnection,
      taskQueue: `test-${target}`,
      workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
      activities: { smokeNative: async () => ({ ok: true, target }) },
    });
    const result = await worker.runUntil(
      temporal.client.workflow.execute("nativeSmokeWorkflow", {
        workflowId: `smoke-${target}`,
        taskQueue: `test-${target}`,
      }),
    );
    expect(result).toEqual({ ok: true, target });
  });

it("recovers a repeated start with the same Temporal execution after a lost acknowledgement", async () => {
  const config: DispatchConfig = {
    environment: "staging",
    apiUrl: "http://127.0.0.1:9",
    address: "localhost:7233",
    prefix: "duplicate-test",
    namespace: temporal.client.options.namespace,
  };
  const job = {
    id: "job",
    tenantId: "tenant",
    target: "rendering" as const,
    kind: "smoke",
    input: {},
    status: "ready" as const,
    billingMode:"fixed" as const, pricingPolicyId:null, checkpoint:null,
    credits: 1,
    deadlineAt: Date.now() + 60000,
    result: null,
    createdAt: Date.now(),
    completedAt: null,
  };
  const message = {
    tenantId: "tenant",
    databaseId: "shard-0",
    eventId: "event",
  };
  const dispatch = {
    job,
    event: { id: "event", type: "native.requested" },
    databaseId: "shard-0",
  };
  await dispatchNative(temporal.client, config, message, dispatch);
  await dispatchNative(temporal.client, config, message, dispatch);
  const description = await temporal.client.workflow
    .getHandle("duplicate-test:native:tenant:job")
    .describe();
  expect(description.type).toBe("renderingWorkflow");
  await temporal.client.workflow
    .getHandle(description.workflowId)
    .terminate("Test cleanup");
});
it("ends paused activities, deduplicates approval signals and resumes within the original deadline",async()=>{
 let attempts=0;const completions:string[]=[];
 const worker=await Worker.create({connection:temporal.nativeConnection,taskQueue:"budget-test",workflowsPath:fileURLToPath(new URL("./workflows.ts",import.meta.url)),activities:{
  executeNative:async()=>++attempts===1?{status:"paused" as const}:{status:"complete" as const,result:{ok:true}},
  completeNative:async(_message:object,status:string)=>{completions.push(status);return {ok:true};},
 }});
 await worker.runUntil(async()=>{
  const handle=await temporal.client.workflow.start("renderingWorkflow",{workflowId:crypto.randomUUID(),taskQueue:"budget-test",args:[{message:{tenantId:"tenant",eventId:"event",databaseId:"shard-0"},job:{target:"rendering",deadlineAt:Date.now()+60000}}]});
  while(attempts===0)await new Promise(resolve=>setTimeout(resolve,10));
  await handle.signal("budget-approved","request:0");await handle.signal("budget-approved","request:0");
  expect(await handle.result()).toEqual({ok:true});
 });
 expect(attempts).toBe(2);expect(completions).toEqual(["succeeded"]);
});
it("does not extend the original deadline while awaiting approval",async()=>{
 const completions:string[]=[];
 const worker=await Worker.create({connection:temporal.nativeConnection,taskQueue:"budget-expiry",workflowsPath:fileURLToPath(new URL("./workflows.ts",import.meta.url)),activities:{executeNative:async()=>({status:"paused" as const}),completeNative:async(_message:object,status:string)=>{completions.push(status);return {ok:true};}}});
 await worker.runUntil(async()=>{
  await expect(temporal.client.workflow.execute("renderingWorkflow",{workflowId:crypto.randomUUID(),taskQueue:"budget-expiry",args:[{message:{tenantId:"tenant",eventId:"event",databaseId:"shard-0"},job:{target:"rendering",deadlineAt:Date.now()+1000}}]})).rejects.toThrow();
 });expect(completions).toEqual(["failed"]);
});
