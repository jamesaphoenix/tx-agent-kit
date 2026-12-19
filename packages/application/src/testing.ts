import {Effect} from "effect";
import {Credits} from "@tx-agent-kit/credits";
import {attempt,type EdgeEnv} from "@tx-agent-kit/runtime";
import {createApplication} from "./application";
import {inTenant} from "./context";
/** An explicit scenario composes public application behaviour on disposable storage. */
export const createTenantScenario=(env:EdgeEnv,options:{email:string;name?:string;credits?:number})=>Effect.gen(function*(){
 const app=createApplication(env);
 const login=yield* attempt(()=>app.auth.api.signUpEmail({body:{email:options.email,name:options.name??"Test user",password:"disposable-test-password-123"}}));
 const actor={userId:login.user.id,headers:new Headers({authorization:`Bearer ${login.token}`})};
 const organization=yield* app.execute("createOrganization",{name:options.name??"Test organization",slug:crypto.randomUUID()},actor);
 const workspaces=yield* app.execute("listWorkspaces",{tenantId:organization.id},actor);
 if(options.credits)yield* inTenant(env,organization.id,Credits.use(service=>service.grant("scenario-fixture",options.credits!)),Credits.Live);
 return {app,actor,organization,workspaces};
});
