import {expect,it,vi} from "vitest";
import {paidActions,BudgetPaused,type Meter} from "./metered";
import {createMeteredActionsFactory} from "@domains/credits/testing";
import {workerContext} from "@tx-agent-kit/testing";
const row=()=>({...createMeteredActionsFactory(workerContext, {tenantId:"tenant",jobId:"job",actionId:"action"}),state:"reserved" as const,actualCredits:null,providerReference:null,providerCostUsd:null,result:null,completedAt:null,reconciledBy:null});
it("returns cached paid output without repeating the provider call",async()=>{
 const execute=vi.fn(async()=>({providerReference:"provider",providerCostUsd:"0.01",result:{ok:true}}));
 const meter:Meter=async()=>({type:"action",value:{...row(),state:"recorded",result:{cached:true}}});
 expect(await paidActions(meter,()=>({}),vi.fn())({actionId:"action",operation:"model",maxCredits:10,execute})).toEqual({cached:true});expect(execute).not.toHaveBeenCalled();
});
it("persists its checkpoint before releasing the activity for budget approval",async()=>{
 const commands:string[]=[];const execute=vi.fn();let pausedCheckpoint:object|undefined;
 const meter:Meter=async command=>{commands.push(command.action);if(command.action==="pause")pausedCheckpoint=command.checkpoint;return {type:"action",value:null};};
 await expect(paidActions(meter,()=>({next:2}),vi.fn())({actionId:"action",operation:"model",maxCredits:10,execute})).rejects.toBeInstanceOf(BudgetPaused);
 expect(pausedCheckpoint).toEqual({next:2});
 expect(commands).toEqual(["allocate","pause"]);expect(execute).not.toHaveBeenCalled();
});
it("never repeats a started call after losing its provider response",async()=>{
 let started=false;const commands:string[]=[];
 const meter:Meter=async command=>{commands.push(command.action);if(command.action==="claim"){if(started)throw new Error("Already started");started=true;}return {type:"action",value:row()};};
 const execute=vi.fn(async()=>{throw new Error("Response lost");});const paid=paidActions(meter,()=>({}),vi.fn());
 const action={actionId:"action",operation:"model",maxCredits:10,execute};
 await expect(paid(action)).rejects.toThrow("Response lost");await expect(paid(action)).rejects.toThrow("Already started");
 expect(execute).toHaveBeenCalledTimes(1);expect(commands).toContain("uncertain");
});
