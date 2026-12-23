import { apikey } from "@domains/auth/schema";
import { env } from "@tx-agent-kit/runtime/testing";
import { connect, run, type Actor, type AppEnv } from "@tx-agent-kit/runtime";
import { eq } from "drizzle-orm";
import { assert, expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { operations } from "../operations";
const setup = async (settings: Partial<AppEnv> = {}) => {
  const app = createApplication({ ...env, ...settings });
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Policy",
      email: crypto.randomUUID() + "@example.test",
      password: "policy-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Policy", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const key = async (grants: string[], issuer: Actor = actor) => {
    const created = await run(
      app.execute(
        "createApiKey",
        { tenantId: org.id, name: "Policy test", operations: grants },
        issuer,
      ),
    );
    const principal = await run(
      app.authenticate(new Headers({ authorization: `Bearer ${created.key}` })),
    );
    assert.exists(principal);
    return { created, actor: principal };
  };
  return { app, actor, org, key };
};
it("discovers contextual rights and applies live presets and exact scopes to keys", async () => {
  const { app, actor, org, key } = await setup();
  const without = await run(app.execute("getCapabilities", {}, actor));
  expect(without.find((op) => op.id === "getCreditAccount")?.status).toBe(
    "requires_context",
  );
  const read = await key(["api:read"]);
  const listed = await run(app.execute("getCapabilities", {}, read.actor));
  expect(listed.find((op) => op.id === "getCreditAccount")?.status).toBe(
    "allowed",
  );
  expect(listed.some((op) => op.id === "reserveCredits")).toBe(false);
  expect(listed.some((op) => op.id === "createApiKey")).toBe(false);
  expect(listed.some((op) => op.id === "adminOrganizations")).toBe(false);
  await expect(
    run(
      app.execute(
        "createWorkspace",
        { tenantId: org.id, name: "Forbidden" },
        read.actor,
      ),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    run(app.execute("getCapabilities", { tenantId: "foreign" }, read.actor)),
  ).rejects.toMatchObject({ code: "forbidden" });
  const explicit = await key(["op:getCreditAccount"]);
  expect(
    (
      await run(
        app.execute("getCreditAccount", { tenantId: org.id }, explicit.actor),
      )
    ).tenantId,
  ).toBe(org.id);
  await expect(
    run(app.execute("listWorkspaces", { tenantId: org.id }, explicit.actor)),
  ).rejects.toMatchObject({ code: "forbidden" });
});
it("keeps an API key in its own organization, even when its creator belongs to another", async () => {
  const { app, actor, key } = await setup();
  const other = await run(
    app.execute(
      "createOrganization",
      { name: "Other", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const { actor: principal } = await key(["api:read"]);
  const refusal = {
    code: "forbidden",
    message: "This API key belongs to another organization.",
  };
  for (const operation of ["getCreditAccount", "getCapabilities"] as const) {
    await run(app.execute(operation, { tenantId: other.id }, actor));
    await expect(
      run(app.execute(operation, { tenantId: other.id }, principal)),
    ).rejects.toMatchObject(refusal);
  }
});
it("accepts an API key that has made a request every few seconds for hours", async () => {
  const { app, key } = await setup();
  const { created } = await key(["api:read"]);
  // What a thousand such requests leave behind when Better Auth counts them.
  await connect(env.CONTROL_DB)
    .update(apikey)
    .set({ requestCount: 1000, lastRequest: new Date() })
    .where(eq(apikey.id, created.id));
  await expect(
    run(app.authenticate(new Headers({ "x-api-key": created.key }))),
  ).resolves.toMatchObject({ credential: "key" });
});
it("answers a call with an API key, and says so, when the session of the call cannot be deleted", async () => {
  const { app, org, key } = await setup({ ENVIRONMENT: "staging" });
  const { actor } = await key(["api:read"]);
  const { internalAdapter } = await app.auth.$context;
  vi.spyOn(internalAdapter, "deleteSession").mockRejectedValue(new Error("connection reset"));
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);

  await run(app.execute("listMembers", { tenantId: org.id }, actor));

  expect(print.mock.calls).toEqual([
    [expect.stringMatching(/session of an API call was not deleted.*connection reset/)],
  ]);
});
it("permits scoped key management but prevents finite-to-live and cross-organization delegation", async () => {
  const { app, org, key } = await setup();
  const finite = await key(["op:createApiKey", "op:getCreditAccount"]);
  await expect(key(["api:read"], finite.actor)).rejects.toMatchObject({
    code: "forbidden",
  });
  const child = await key(["op:getCreditAccount"], finite.actor);
  expect(
    (
      await run(
        app.execute("getCreditAccount", { tenantId: org.id }, child.actor),
      )
    ).tenantId,
  ).toBe(org.id);
  await expect(key(["op:listWorkspaces"], finite.actor)).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(key(["listWorkspaces"])).rejects.toMatchObject({
    code: "invalid",
    message: expect.stringContaining('"listWorkspaces"'),
  });
  const live = await key(["api:write", "api:read"]);
  expect((await key(["api:read"], live.actor)).created.key).toBeTruthy();
  await expect(
    run(
      app.execute(
        "createApiKey",
        { tenantId: "foreign", name: "No", operations: ["api:read"] },
        live.actor,
      ),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});
it("rechecks current role after discovery, including owner and system administrator restrictions", async () => {
  const { app, actor, org } = await setup();
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Admin",
      email: crypto.randomUUID() + "@example.test",
      password: "policy-test-password-123",
    },
  });
  await app.auth.api.addMember({
    body: { organizationId: org.id, userId: login.user.id, role: "admin" },
  });
  const admin = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  const created = await run(
    app.execute(
      "createApiKey",
      {
        tenantId: org.id,
        name: "Live role",
        operations: ["api:read", "api:write"],
      },
      admin,
    ),
  );
  const principal = await run(
    app.authenticate(new Headers({ authorization: `Bearer ${created.key}` })),
  );
  assert.exists(principal);
  const before = await run(app.execute("getCapabilities", {}, principal));
  expect(before.some((op) => op.id === "createApiKey")).toBe(true);
  expect(before.some((op) => op.id === "deleteOrganization")).toBe(false);
  const members = await run(
    app.execute("listMembers", { tenantId: org.id }, actor),
  );
  const adminMember = members.items.find((row) => row.userId === admin.userId);
  assert.exists(adminMember);
  await app.auth.api.updateMemberRole({
    headers: actor.headers,
    body: {
      organizationId: org.id,
      memberId: adminMember.id,
      role: "member",
    },
  });
  expect(
    (await run(app.execute("getCapabilities", {}, principal))).some(
      (op) => op.id === "createApiKey",
    ),
  ).toBe(false);
  await expect(
    run(
      app.execute(
        "createApiKey",
        { tenantId: org.id, name: "Revoked role", operations: ["api:read"] },
        principal,
      ),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(
    (
      await run(
        app.execute("getCreditAccount", { tenantId: org.id }, principal),
      )
    ).tenantId,
  ).toBe(org.id);
  await expect(
    run(
      app.execute(
        "getCapabilities",
        { tenantId: org.id, workspaceId: "foreign" },
        principal,
      ),
    ),
  ).rejects.toMatchObject({ code: "not_found" });
  const privileged = createApplication({ ...env, ENABLED_MODULES: "admin" });
  expect(
    (
      await run(
        privileged.execute("getCapabilities", { tenantId: org.id }, actor),
      )
    ).some((op) => op.id === "adminOrganizations"),
  ).toBe(false);
});
it("applies exclusions to discovery and blocks direct excluded API execution", async () => {
  const { app, actor, org } = await setup(),
    operation = operations.find((op) => op.id === "getCreditAccount");
  assert.exists(operation);
  const original = operation.surfaces;
  try {
    operation.surfaces = { mcp: "Available through HTTP and CLI only" };
    const capability = (
      await run(app.execute("getCapabilities", { tenantId: org.id }, actor))
    ).find((op) => op.id === operation.id);
    assert.exists(capability);
    expect(capability.surfaces).not.toContain("mcp");
    expect(capability.surfaces).toContain("cli");
    operation.surfaces = { api: "Internal application operation only" };
    expect(
      (
        await run(app.execute("getCapabilities", { tenantId: org.id }, actor))
      ).some((op) => op.id === operation.id),
    ).toBe(false);
    await expect(
      run(app.execute(operation.id, { tenantId: org.id }, actor)),
    ).rejects.toMatchObject({ code: "not_found" });
  } finally {
    if (original === undefined) delete operation.surfaces;
    else operation.surfaces = original;
  }
});
