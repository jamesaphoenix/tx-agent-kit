import {Effect} from "effect";
import Stripe from "stripe";
import {user} from "@domains/auth";
import {Credits} from "@domains/credits";
import {member,organization} from "@domains/organization";
import {attempt,connect,type EdgeEnv} from "@tx-agent-kit/runtime";
import {createApplication} from "./application";
import {inTenant} from "./platform/context";
export { createEmailFeedbackToken } from "@domains/feedback";
/** An explicit scenario composes public application behaviour on disposable storage. */
export const createTenantScenario=(env:EdgeEnv,options:{email:string;name?:string;credits?:number})=>Effect.gen(function*(){
 const app=createApplication(env);
 const login=yield* attempt(()=>app.auth.api.signUpEmail({body:{email:options.email,name:options.name??"Test user",password:"disposable-test-password-123"}}));
 const actor={userId:login.user.id,headers:new Headers({authorization:`Bearer ${login.token}`})};
 const organization=yield* app.execute("createOrganization",{name:options.name??"Test organization",slug:crypto.randomUUID()},actor);
 const workspaces=yield* app.execute("listWorkspaces",{tenantId:organization.id},actor);
 const credits=options.credits;
 if(credits)yield* inTenant(env,organization.id,Credits.use(service=>service.grant("scenario-fixture",credits)),Credits.Live);
 return {app,actor,organization,workspaces};
});

/** Inserts a user who owns a new organization straight into the control database, without signing up or placing the tenant. */
export const seedOrganizationOwner = (
  controlDb: EdgeEnv["CONTROL_DB"],
  owner: { tenantId: string; userId: string; userName: string; organizationName: string },
) => {
  const db = connect(controlDb);
  return Effect.all([
    attempt(() => db.insert(user).values({
      id: owner.userId,
      name: owner.userName,
      email: `${owner.userId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    attempt(() => db.insert(organization).values({
      id: owner.tenantId,
      name: owner.organizationName,
      slug: owner.tenantId,
      createdAt: new Date(),
    })),
    attempt(() => db.insert(member).values({
      id: crypto.randomUUID(),
      organizationId: owner.tenantId,
      userId: owner.userId,
      role: "owner",
      createdAt: new Date(),
    })),
  ], { discard: true });
};

/** Adds this many new people to an organization with one role, and returns their user IDs. */
export const addMembers = (
  controlDb: EdgeEnv["CONTROL_DB"],
  tenantId: string,
  role: string,
  count: number,
) => {
  const people = Array.from({ length: count }, () => crypto.randomUUID());
  return attempt(() =>
    controlDb.batch(
      people.flatMap((id) => [
        controlDb
          .prepare(`INSERT INTO "user" (id, name, email) VALUES (?, 'Member', ?)`)
          .bind(id, `${id}@example.test`),
        controlDb
          .prepare(
            "INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT ?, id, ?, ?, created_at FROM organization WHERE id = ?",
          )
          .bind(id, id, role, tenantId),
      ]),
    ),
  ).pipe(Effect.as(people));
};

const WEBHOOK_SECRET = "whsec_test_fixture";

/** Builds a webhook event the way production receives one: signed, then verified and parsed by the Stripe SDK. */
export const stripeEvent = (type: Stripe.Event.Type, object: object, created: number) =>
  Effect.gen(function* () {
    const { webhooks } = new Stripe("sk_test_fixture");
    const cryptoProvider = Stripe.createSubtleCryptoProvider();
    const payload = JSON.stringify({
      id: crypto.randomUUID(),
      object: "event",
      api_version: null,
      livemode: false,
      pending_webhooks: 0,
      request: null,
      type,
      created,
      data: { object },
    });
    const header = yield* attempt(() => webhooks.generateTestHeaderStringAsync({ payload, secret: WEBHOOK_SECRET, cryptoProvider }));
    return yield* attempt(() => webhooks.constructEventAsync(payload, header, WEBHOOK_SECRET, undefined, cryptoProvider));
  });
