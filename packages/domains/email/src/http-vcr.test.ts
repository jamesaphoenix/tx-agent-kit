import { mkdtemp,rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it } from "vitest";
import { createHttpVcr } from "@tx-agent-kit/http-vcr";
import { provideScoped, run } from "@tx-agent-kit/runtime";
import { EmailDelivery, emailDeliveryLayer } from "./service";
it("replays the real email adapter's success and rejection contracts without a provider call",async()=>{
 const root=await mkdtemp(join(tmpdir(),"email-vcr-")),path=join(root,"resend.json");
 const deliver=(transport:typeof fetch,key:string)=>run(provideScoped(EmailDelivery.use(service=>service.send("recipient@example.test","Invite","Fixture invite",key)),emailDeliveryLayer({local:false,apiKey:"fixture-not-a-real-key",from:"sender@example.test"},transport)));
 try{
  let calls=0;
  const recording=await createHttpVcr({path,mode:"record",origins:["https://api.resend.com"],fetch:async input=>{
   const request=new Request(input);expect(request.headers.get("idempotency-key")).toMatch(/^invite:/);expect(await request.json()).toEqual({from:"sender@example.test",to:"recipient@example.test",subject:"Invite",text:"Fixture invite"});
   return calls++===0?Response.json({id:"provider-fixture"}):Response.json({message:"Forbidden"},{status:403});
  }});
  await deliver(recording.fetch,"invite:success");await expect(deliver(recording.fetch,"invite:failure")).rejects.toMatchObject({code:"unavailable"});await recording.save();
  const replay=await createHttpVcr({path,mode:"replay",origins:["https://api.resend.com"]});
  await deliver(replay.fetch,"invite:success");await expect(deliver(replay.fetch,"invite:failure")).rejects.toMatchObject({code:"unavailable"});replay.assertComplete();expect(calls).toBe(2);
 }finally{await rm(root,{recursive:true,force:true});}
});
