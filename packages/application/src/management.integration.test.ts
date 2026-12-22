import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { assert, expect, it } from "vitest";
import { createApplication } from "./application";

const sessionEmail = async (
  app: ReturnType<typeof createApplication>,
  headers: Headers,
) => {
  const session = await app.auth.api.getSession({ headers });
  assert.exists(session);
  return session.user.email;
};
const fixture = async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Management",
      email: crypto.randomUUID() + "@example.test",
      password: "management-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: "Bearer " + login.token }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Management", slug: crypto.randomUUID() },
      actor,
    ),
  );
  return { app, actor, org };
};
it("transfers ownership atomically, protects owners, and deletes only as the new owner", async () => {
  const { app, actor, org } = await fixture();
  const other = await fixture();
  const invitation = await run(
    app.execute(
      "createInvitation",
      {
        tenantId: org.id,
        email: await sessionEmail(app, other.actor.headers),
        role: "member",
      },
      actor,
    ),
  );
  await run(
    app.execute("acceptInvitation", { id: invitation.id }, other.actor),
  );
  const members = await run(
    app.execute("listMembers", { tenantId: org.id }, actor),
  );
  const self = members.find(
      (m: { userId: string }) => m.userId === actor.userId,
    ),
    target = members.find(
      (m: { userId: string }) => m.userId === other.actor.userId,
    );
  assert.exists(self);
  assert.exists(target);
  await expect(
    run(app.execute("removeMember", { tenantId: org.id, id: self.id }, actor)),
  ).rejects.toThrow();
  await run(
    app.execute(
      "transferOwnership",
      { tenantId: org.id, id: target.id },
      actor,
    ),
  );
  expect(
    await run(app.execute("listOrganizations", {}, other.actor)),
  ).toContainEqual({ id: org.id, name: "Management", role: "owner" });
  await expect(
    run(app.execute("deleteOrganization", { tenantId: org.id }, actor)),
  ).rejects.toThrow();
  expect(
    await run(
      app.execute("deleteOrganization", { tenantId: org.id }, other.actor),
    ),
  ).toEqual({ ok: true });
  expect(
    await run(app.execute("listOrganizations", {}, other.actor)),
  ).not.toContainEqual(expect.objectContaining({ id: org.id }));
});
it("uses scoped API keys for permitted vendor writes without permitting tenant or operation escalation", async () => {
  const { app, actor, org } = await fixture();
  const foreign = await fixture();
  const key = await run(
    app.execute(
      "createApiKey",
      {
        tenantId: org.id,
        name: "Workspace creator",
        expiresIn: 86400,
        operations: ["createWorkspace", "listWorkspaces"],
      },
      actor,
    ),
  );
  const principal = await run(
    app.authenticate(new Headers({ authorization: "Bearer " + key.key })),
  );
  assert.exists(principal);
  const workspace = await run(
    app.execute(
      "createWorkspace",
      { tenantId: org.id, name: "Key-created" },
      principal,
    ),
  );
  expect(
    await run(app.execute("listWorkspaces", { tenantId: org.id }, principal)),
  ).toContainEqual(
    expect.objectContaining({ id: workspace.id, name: "Key-created" }),
  );
  await expect(
    run(
      app.execute(
        "createWorkspace",
        { tenantId: foreign.org.id, name: "Denied" },
        principal,
      ),
    ),
  ).rejects.toThrow();
  await expect(
    run(
      app.execute(
        "deleteWorkspace",
        { tenantId: org.id, id: workspace.id },
        principal,
      ),
    ),
  ).rejects.toThrow();
  await run(
    app.execute("revokeApiKey", { tenantId: org.id, id: key.id }, actor),
  );
  expect(await run(app.authenticate(principal.headers))).toBeUndefined();
});

it("handles multi-role owners consistently and isolates team member listings by organization", async () => {
  const { Organizations } = await import("@tx-agent-kit/organization");
  const { inControl } = await import("./platform/context");
  const { app, actor, org: orgA } = await fixture();
  const other = await fixture();

  // Add actor as a member of orgB and assign them to a workspace in orgB.
  const invB = await run(
    app.execute(
      "createInvitation",
      {
        tenantId: other.org.id,
        email: await sessionEmail(app, actor.headers),
        role: "member",
      },
      other.actor,
    ),
  );
  await run(app.execute("acceptInvitation", { id: invB.id }, actor));
  const teamB = await run(
    app.execute(
      "createWorkspace",
      { tenantId: other.org.id, name: "Foreign Team" },
      other.actor,
    ),
  );
  await run(
    app.execute(
      "assignWorkspaceMember",
      { tenantId: other.org.id, id: teamB.id, userId: actor.userId },
      other.actor,
    ),
  );

  // Querying orgA with orgB's teamId must return empty (never leak members across orgs).
  const leaked = await run(
    inControl(
      env,
      Organizations.use((s) => s.listTeamMembersWithUsers(orgA.id, teamB.id)),
      Organizations.Live,
    ),
  );
  expect(leaked).toEqual([]);

  // Multi-role "owner,admin" must still be permitted to transfer ownership.
  const multiRoleUser = await fixture();
  const invMulti = await run(
    app.execute(
      "createInvitation",
      {
        tenantId: orgA.id,
        email: await sessionEmail(app, multiRoleUser.actor.headers),
        role: "member",
      },
      actor,
    ),
  );
  await run(
    app.execute("acceptInvitation", { id: invMulti.id }, multiRoleUser.actor),
  );
  await env.CONTROL_DB.prepare(
    "UPDATE member SET role = 'owner,admin' WHERE organization_id = ? AND user_id = ?",
  )
    .bind(orgA.id, multiRoleUser.actor.userId)
    .run();

  const invA = await run(
    app.execute(
      "createInvitation",
      {
        tenantId: orgA.id,
        email: await sessionEmail(app, other.actor.headers),
        role: "member",
      },
      actor,
    ),
  );
  await run(app.execute("acceptInvitation", { id: invA.id }, other.actor));
  const membersA = await run(
    app.execute("listMembers", { tenantId: orgA.id, limit: 10 }, actor),
  );
  const targetA = membersA.find((m) => m.userId === other.actor.userId);
  assert.exists(targetA);
  await expect(
    run(
      app.execute(
        "transferOwnership",
        { tenantId: orgA.id, id: targetA.id },
        multiRoleUser.actor,
      ),
    ),
  ).resolves.toEqual({ ok: true });

  // Verify audit log operation is wired through Audit.auditLogPage.
  await run(
    app.execute(
      "createFeature",
      { tenantId: orgA.id, title: "Audit check", description: "desc" },
      other.actor,
    ),
  );
  const auditLogs = await run(
    app.execute("listAuditLog", { tenantId: orgA.id, limit: 5 }, other.actor),
  );
  expect(auditLogs.length).toBeGreaterThanOrEqual(1);
});
