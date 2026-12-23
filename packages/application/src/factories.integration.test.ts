import {Effect} from "effect";
import {expect,it} from "vitest";
import {connect,run} from "@tx-agent-kit/runtime";
import {env} from "@tx-agent-kit/runtime/testing";
import {workerContext} from "@tx-agent-kit/testing";
import {createUserFactory,userFactory} from "@domains/auth/testing";
import {createOrganizationFactory,createTeamFactory,createMemberFactory,createTeamMemberFactory} from "@domains/organization/testing";
import {user} from "@domains/auth";
import {organization,team,member,teamMember} from "@domains/organization";
import {createTenantScenario} from "./testing";
it("inserts typed relationship factories into the real control database",async()=>{
 const owner=createUserFactory(workerContext, {email:`${crypto.randomUUID()}@example.test`});
 const org=createOrganizationFactory(workerContext),workspace=createTeamFactory(workerContext, {organizationId:org.id});
 const membership=createMemberFactory(workerContext, {organizationId:org.id,userId:owner.id,role:"owner"});
 const workspaceMember=createTeamMemberFactory(workerContext, {teamId:workspace.id,userId:owner.id});
 const database=connect(env.CONTROL_DB);
 await database.batch([database.insert(user).values(owner),database.insert(organization).values(org),database.insert(team).values(workspace),database.insert(member).values(membership),database.insert(teamMember).values(workspaceMember)]);
 expect((await database.select().from(teamMember)).some(row=>row.id===workspaceMember.id)).toBe(true);
});
it("composes an authenticated tenant scenario through real services",async()=>{
 const fixture=await run(createTenantScenario(env,{email:`${crypto.randomUUID()}@example.test`,credits:10}));
 expect(fixture.workspaces).toHaveLength(1);
 expect((await run(fixture.app.execute("getCreditAccount",{tenantId:fixture.organization.id},fixture.actor))).balance).toBe(10);
});
it("keeps the error of the database when it refuses a row", async () => {
  const database = connect(env.CONTROL_DB);
  const { email } = await userFactory.insert(workerContext, database);
  const again = userFactory.insertEffect(workerContext, database, { email });
  expect(await run(Effect.flip(again))).toMatchObject({
    _tag: "FactoryError",
    table: "user",
    cause: { cause: { code: "23505", table: "user", constraint: "user_email_key" } },
  });
});
