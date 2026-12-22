import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { assert, expect, it } from "vitest";
import { createApplication } from "./index";
it("runs organization and workspace operations directly with shared authorization", async () => {
  const app = createApplication(env);
  const email = `${crypto.randomUUID()}@example.test`;
  const result = await app.auth.api.signUpEmail({
    body: { name: "Builder", email, password: "application-test-password-123" },
  });
  const actor = {
    userId: result.user.id,
    headers: new Headers({ authorization: `Bearer ${result.token}` }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Direct application", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const teams = await run(
    app.execute("listWorkspaces", { tenantId: org.id }, actor),
  );
  expect(teams.length).toBeGreaterThan(0);
  const team = await run(
    app.execute(
      "createWorkspace",
      { tenantId: org.id, name: "Feature development" },
      actor,
    ),
  );
  expect(team.id).toBeTruthy();
  await expect(
    run(
      app.execute(
        "listWorkspaces",
        { tenantId: org.id },
        { userId: "foreign", headers: new Headers() },
      ),
    ),
  ).rejects.toThrow();
  await expect(
    run(app.execute("createWorkspace", { tenantId: org.id, name: "" }, actor)),
  ).rejects.toThrow();
});
it("enforces workspace assignment, API key scope, revocation and owner protections", async () => {
  const app = createApplication(env);
  const create = async () => {
    const result = await app.auth.api.signUpEmail({
      body: {
        name: "Builder",
        email: crypto.randomUUID() + "@example.test",
        password: "application-test-password-123",
      },
    });
    return {
      userId: result.user.id,
      headers: new Headers({ authorization: `Bearer ${result.token}` }),
    };
  };
  const owner = await create(),
    person = await create();
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Permissions", slug: crypto.randomUUID() },
      owner,
    ),
  );
  await app.auth.api.addMember({
    body: { organizationId: org.id, userId: person.userId, role: "member" },
  });
  const teams = await run(
    app.execute("listWorkspaces", { tenantId: org.id }, owner),
  );
  await expect(
    run(
      app.execute(
        "getWorkspace",
        { tenantId: org.id, id: teams[0].id },
        person,
      ),
    ),
  ).rejects.toThrow();
  await run(
    app.execute(
      "assignWorkspaceMember",
      { tenantId: org.id, id: teams[0].id, userId: person.userId },
      owner,
    ),
  );
  expect(
    (
      await run(
        app.execute(
          "getWorkspace",
          { tenantId: org.id, id: teams[0].id },
          person,
        ),
      )
    ).id,
  ).toBe(teams[0].id);
  await expect(
    run(
      app.execute(
        "createWorkspace",
        { tenantId: org.id, name: "Forbidden" },
        person,
      ),
    ),
  ).rejects.toThrow();
  const key = await run(
    app.execute(
      "createApiKey",
      { tenantId: org.id, name: "Read only", operations: ["getCreditAccount"] },
      owner,
    ),
  );
  const principal = await run(
    app.authenticate(new Headers({ authorization: `Bearer ${key.key}` })),
  );
  expect(principal).toBeTruthy();
  expect(
    (
      await run(
        app.execute("getCreditAccount", { tenantId: org.id }, principal),
      )
    ).balance,
  ).toBe(0);
  await expect(
    run(app.execute("getCreditAccount", { tenantId: "foreign" }, principal)),
  ).rejects.toThrow();
  await expect(
    run(
      app.execute(
        "reserveCredits",
        { tenantId: org.id, id: "no", amount: 1, operation: "test" },
        principal,
      ),
    ),
  ).rejects.toThrow();
  await run(
    app.execute("revokeApiKey", { tenantId: org.id, id: key.id }, owner),
  );
  expect(
    await run(
      app.authenticate(new Headers({ authorization: `Bearer ${key.key}` })),
    ),
  ).toBeUndefined();
  const members = await run(
      app.execute("listMembers", { tenantId: org.id }, owner),
    ),
    ownerRow = members.find(
      (m: { userId: string }) => m.userId === owner.userId,
    );
  assert.exists(ownerRow);
  await expect(
    run(
      app.execute(
        "removeMember",
        { tenantId: org.id, id: ownerRow.id },
        owner,
      ),
    ),
  ).rejects.toThrow();
});
it("gates optional modules and keeps feedback separate from organization membership", async () => {
  const app = createApplication(env),
    result = await app.auth.api.signUpEmail({
      body: {
        name: "Feedback",
        email: crypto.randomUUID() + "@example.test",
        password: "application-test-password-123",
      },
    }),
    actor = {
      userId: result.user.id,
      headers: new Headers({ authorization: `Bearer ${result.token}` }),
    };
  const request = await run(
    app.execute(
      "createFeedback",
      { title: "Standalone feedback", description: "No organization required" },
      actor,
    ),
  );
  expect(
    (await run(app.execute("listFeedback", {}))).some(
      (r: { id: string }) => r.id === request.id,
    ),
  ).toBe(true);
  await expect(
    run(app.execute("adminOrganizations", {}, actor)),
  ).rejects.toThrow();
  await expect(
    run(
      app.execute("feedbackStatus", { id: request.id, status: "done" }, actor),
    ),
  ).rejects.toThrow();
  await Promise.all([
    run(app.execute("voteFeedback", { id: request.id }, actor)),
    run(app.execute("voteFeedback", { id: request.id }, actor)),
  ]);
  const voted = (await run(app.execute("listFeedback", {}))).find(
    (r: { id: string }) => r.id === request.id,
  );
  assert.exists(voted);
  expect(voted.voteCount).toBe(1);
});

it("drains pending outbox events, creates notifications, flushes emails, and leaves native.* events untouched", async () => {
  const drainEnv = { ...env, TEMPORAL_ENABLED: "true" };
  const app = createApplication(drainEnv);
  const email = `${crypto.randomUUID()}@example.test`;
  const result = await app.auth.api.signUpEmail({
    body: {
      name: "Drainer",
      email,
      password: "application-test-password-123",
    },
  });
  const actor = {
    userId: result.user.id,
    headers: new Headers({ authorization: `Bearer ${result.token}` }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Drain Org", slug: crypto.randomUUID() },
      actor,
    ),
  );
  await run(
    app.execute(
      "createFeature",
      {
        tenantId: org.id,
        title: "Drain test feature",
        description: "Verify outbox drain runs end to end",
      },
      actor,
    ),
  );
  await run(
    app.execute(
      "requestNativeJob",
      {
        tenantId: org.id,
        id: crypto.randomUUID(),
        target: "rendering",
        kind: "smoke",
        input: { test: true },
        credits: 1,
        deadlineAt: Date.now() + 60_000,
      },
      actor,
    ),
  );

  const before = await run(
    app.execute("listJobs", { tenantId: org.id }, actor),
  );
  const featureBefore = before.find((e) => e.type === "feature.created");
  const nativeBefore = before.find((e) => e.type === "native.job.created");
  expect(featureBefore?.publishedAt).toBeNull();
  expect(nativeBefore?.publishedAt).toBeNull();

  const drained = await run(
    app.execute("drainJobs", { tenantId: org.id }, actor),
  );
  expect(drained).toEqual({ ok: true });

  const after = await run(app.execute("listJobs", { tenantId: org.id }, actor));
  const featureAfter = after.find((e) => e.id === featureBefore?.id);
  const nativeAfter = after.find((e) => e.id === nativeBefore?.id);
  expect(typeof featureAfter?.publishedAt).toBe("number");
  expect(nativeAfter?.publishedAt).toBeNull();

  const notifications = await run(
    app.execute("listNotifications", { tenantId: org.id }, actor),
  );
  expect(
    notifications.some((n) => n.title.includes("feature: created")),
  ).toBe(true);

  const previews = await run(
    app.execute("emailPreviews", { tenantId: org.id }, actor),
  );
  expect(
    previews.some(
      (p) =>
        p.recipient === email &&
        p.status === "sent" &&
        p.subject.includes("feature: created"),
    ),
  ).toBe(true);
});

it("does not starve feature.created outbox events behind >100 unpublished native.requested rows in drainJobs", async () => {
  const app = createApplication(env);
  const email = `${crypto.randomUUID()}@example.test`;
  const result = await app.auth.api.signUpEmail({
    body: {
      name: "Unstarved Drainer",
      email,
      password: "application-test-password-123",
    },
  });
  const actor = {
    userId: result.user.id,
    headers: new Headers({ authorization: `Bearer ${result.token}` }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "No Starvation Org", slug: crypto.randomUUID() },
      actor,
    ),
  );

  // Insert 110 unpublished native.requested rows with earlier timestamps than the upcoming feature.created row.
  const baseCreatedAt = Date.now() - 120_000;
  const statements = Array.from({ length: 110 }, (_, index) =>
    env.SHARD_0.prepare(
      "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, ?, 'native.requested', ?, ?)",
    ).bind(
      `native-starve-${org.id}-${String(index).padStart(3, "0")}`,
      org.id,
      JSON.stringify({ jobId: `job-${index}` }),
      baseCreatedAt + index,
    ),
  );
  await env.SHARD_0.batch(statements);

  await run(
    app.execute(
      "createFeature",
      {
        tenantId: org.id,
        title: "Must not starve",
        description: "Delivered despite >100 earlier native.requested rows",
      },
      actor,
    ),
  );

  const drained = await run(
    app.execute("drainJobs", { tenantId: org.id }, actor),
  );
  expect(drained).toEqual({ ok: true });

  const featureEvent = await env.SHARD_0.prepare(
    "SELECT id, published_at FROM domain_events WHERE tenant_id = ? AND type = 'feature.created' LIMIT 1",
  )
    .bind(org.id)
    .first<{ id: string; published_at: number | null }>();
  expect(featureEvent).not.toBeNull();
  expect(typeof featureEvent?.published_at).toBe("number");

  const unpublishedNative = await env.SHARD_0.prepare(
    "SELECT COUNT(*)::int AS count FROM domain_events WHERE tenant_id = ? AND type = 'native.requested' AND published_at IS NULL",
  )
    .bind(org.id)
    .first<{ count: number }>();
  expect(unpublishedNative?.count).toBe(110);
});
