import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createApplication,
  type OperationId,
  type RequestFields,
} from "@tx-agent-kit/application";
import {
  LocalRuntimeLive,
  LocalSeed,
  type LocalPersona,
} from "@tx-agent-kit/local-runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { drainLocalJobs } from "./jobs";
import { signInPersona } from "./local/personas";

const app = createApplication(env);
let root = "";
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cli-local-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const signIn = (persona: LocalPersona) =>
  Effect.runPromise(
    signInPersona(app, root, persona).pipe(Effect.provide(LocalRuntimeLive)),
  );

it("gives the owner an organization, a workspace and credits, once", async () => {
  const { actor, login } = await signIn("owner");
  const { tenantId } = login;
  const read = Effect.gen(function* () {
    return {
      organizations: (yield* app.execute("listOrganizations", {}, actor)).items.map(({ id }) => id),
      workspaces: (yield* app.execute("listWorkspaces", { tenantId }, actor)).map(({ id }) => id),
      balance: (yield* app.execute("getCreditAccount", { tenantId }, actor)).balance,
    };
  });
  const first = await Effect.runPromise(read);
  expect(first).toEqual({
    organizations: [tenantId],
    workspaces: [login.workspaceId],
    balance: 1000,
  });

  expect((await signIn("owner")).login).toEqual(login);
  expect(await Effect.runPromise(read)).toEqual(first);
});

it("adds an admin and a member to the owner's organization, once", async () => {
  // Signs the owner in as well, so the order does not matter.
  const member = await signIn("member");
  const admin = await signIn("admin");
  await signIn("member");
  const owner = await signIn("owner");
  const { tenantId, workspaceId } = owner.login;
  expect([admin.login, member.login]).toMatchObject([
    { tenantId, workspaceId },
    { tenantId, workspaceId },
  ]);

  const { items: members } = await Effect.runPromise(
    app.execute("listMembers", { tenantId }, owner.actor),
  );
  expect(
    Object.fromEntries(members.map(({ userId, role }) => [userId, role])),
  ).toEqual({
    [owner.actor.userId]: "owner",
    [admin.actor.userId]: "admin",
    [member.actor.userId]: "member",
  });
  expect(members).toHaveLength(3);
  // A member only sees workspaces it was added to.
  const visible = await Effect.runPromise(
    app.execute("listWorkspaces", { tenantId }, member.actor),
  );
  expect(visible.map(({ id }) => id)).toEqual([workspaceId]);
});

it("goes back to where a persona worked last, as long as that exists", async () => {
  const { actor, login } = await signIn("owner");
  const { tenantId } = login;
  const other = await Effect.runPromise(
    app.execute("createWorkspace", { tenantId, name: "Other" }, actor),
  );
  const workAt = (place: { tenantId?: string; workspaceId: string }) =>
    Effect.runPromise(
      LocalSeed.use((seed) =>
        seed.writePersonaContext(root, "owner", { ...login, ...place }),
      ).pipe(Effect.provide(LocalRuntimeLive)),
    );
  await workAt({ workspaceId: other.id });
  expect((await signIn("owner")).login.workspaceId).toBe(other.id);

  await Effect.runPromise(
    app.execute("deleteWorkspace", { tenantId, id: other.id }, actor),
  );
  expect((await signIn("owner")).login).toEqual(login);

  // Resetting the data deletes the organization as well.
  await workAt({ tenantId: "deleted", workspaceId: "deleted" });
  expect((await signIn("owner")).login).toEqual(login);
});

it("says why a persona could not sign in, and makes no account for it", async () => {
  const signUp = vi.spyOn(app.auth.api, "signUpEmail");
  vi.spyOn(app.auth.api, "signInEmail").mockRejectedValue(new Error("The database is down"));
  await expect(signIn("owner")).rejects.toMatchObject({
    cause: { message: "The database is down" },
  });
  expect(signUp).not.toHaveBeenCalled();
});

it("does the work that waits for the worker, once", async () => {
  const { actor, login } = await signIn("owner");
  const execute = <Id extends OperationId>(id: Id, input: RequestFields) =>
    app.execute(id, input, actor);
  const drain = (tenantId: string) =>
    Effect.runPromise(Effect.result(drainLocalJobs(execute, env, { tenantId })));

  await Effect.runPromise(
    app.execute("createFeature", { tenantId: login.tenantId, title: "News", description: "" }, actor),
  );
  const first = await drain(login.tenantId);
  expect(first).toMatchObject({ _tag: "Success", success: { failed: 0 } });
  expect(first).not.toMatchObject({ success: { delivered: 0 } });
  expect(await drain(login.tenantId)).toMatchObject({
    success: { delivered: 0, failed: 0, emailsSent: 0 },
  });
  expect(await drain("somebody-else")).toMatchObject({ _tag: "Failure" });
});
