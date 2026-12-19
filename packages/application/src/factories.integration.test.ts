import {expect,it} from "vitest";
import {connect,run} from "@tx-agent-kit/runtime";
import {env} from "@tx-agent-kit/runtime/testing";
import {createUserFactory} from "@tx-agent-kit/auth/testing";
import {createOrganizationFactory,createTeamFactory,createMemberFactory,createTeamMemberFactory} from "@tx-agent-kit/organization/testing";
import {user} from "@tx-agent-kit/auth";
import {organization,team,member,teamMember} from "@tx-agent-kit/organization";
import {createTenantScenario} from "./testing";
it("inserts typed relationship factories into the real control database",async()=>{
 const owner=createUserFactory({email:`${crypto.randomUUID()}@example.test`});
 const org=createOrganizationFactory(),workspace=createTeamFactory({organizationId:org.id});
 const membership=createMemberFactory({organizationId:org.id,userId:owner.id,role:"owner"});
 const workspaceMember=createTeamMemberFactory({teamId:workspace.id,userId:owner.id});
 const database=connect(env.CONTROL_DB);
 await database.batch([database.insert(user).values(owner),database.insert(organization).values(org),database.insert(team).values(workspace),database.insert(member).values(membership),database.insert(teamMember).values(workspaceMember)]);
 expect((await database.select().from(teamMember)).some(row=>row.id===workspaceMember.id)).toBe(true);
});
it("composes an authenticated tenant scenario through real services",async()=>{
 const fixture=await run(createTenantScenario(env,{email:`${crypto.randomUUID()}@example.test`,credits:10}));
 expect(fixture.workspaces).toHaveLength(1);
 expect((await run(fixture.app.execute("getCreditAccount",{tenantId:fixture.organization.id},fixture.actor))).balance).toBe(10);
});
