import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LocalRuntimeLive,
  LocalSeed,
  ensureWorktreeContext,
  withFileLock,
  type LocalPersonaContext,
} from "@tx-agent-kit/local-runtime";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { withLocal } from "./session";

const login: LocalPersonaContext = {
  email: "owner@local.example.test",
  password: "local-password",
  tenantId: "org_1",
  workspaceId: "ws_1",
};
let root = "";
let api: Server;
/** What the API was asked to do, with the login it was sent. */
let requests: string[] = [];

/** A checkout in which `pnpm dev` runs, with an API that says it belongs to this worktree. */
const runDevStack = async (worktreeId?: string) => {
  const { id, ports } = await ensureWorktreeContext(root);
  api = createServer((request, response) => {
    // Everybody may ask which worktree it belongs to.
    if (request.url !== "/api/health")
      requests.push(
        `${request.method} ${request.url} ${request.headers.authorization ?? ""}`.trim(),
      );
    const body = request.url?.startsWith("/api/auth/sign-in")
      ? { token: "session-token", user: { id: "user_1" } }
      : [
          {
            id: "ws_1",
            name: "First",
            memberCount: 1,
            organizationId: "org_1",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: null,
          },
        ];
    response.writeHead(200, {
      "content-type": "application/json",
      "x-tx-worktree": worktreeId ?? id,
    });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((listening) => api.listen(ports.api, "127.0.0.1", listening));
  await writeFile(
    join(root, "state/runtime.json"),
    JSON.stringify({
      root,
      pid: process.pid,
      startedAt: "2026-12-22T09:00:00.000Z",
      services: ["api"],
    }),
  );
};
const listWorkspaces = () =>
  Effect.runPromise(
    // `pnpm dev` renews this lock for as long as it runs.
    withFileLock(join(root, "state/dev"), { staleMs: 2_000 }).pipe(
      Effect.andThen(
        withLocal(root, "owner", ({ execute, login: { tenantId } }) =>
          execute("listWorkspaces", { tenantId }),
        ),
      ),
      Effect.scoped,
      Effect.provide(LocalRuntimeLive),
    ),
  );
const saveLogin = () =>
  Effect.runPromise(
    LocalSeed.use((seed) => seed.writePersonaContext(root, "owner", login)).pipe(
      Effect.provide(LocalRuntimeLive),
    ),
  );

beforeEach(async () => {
  requests = [];
  root = await realpath(await mkdtemp(join(tmpdir(), "cli-attach-")));
  execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(async () => {
  await new Promise((closed) => api.close(closed));
  await rm(root, { recursive: true, force: true });
});

it("works through the API of a running pnpm dev", async () => {
  await runDevStack();
  await saveLogin();
  expect(await listWorkspaces()).toMatchObject([{ id: "ws_1", name: "First" }]);
  expect(requests).toEqual([
    "POST /api/auth/sign-in/email",
    "GET /api/organizations/org_1/workspaces Bearer session-token",
  ]);
});

it("sends no password to the API of another worktree", async () => {
  await runDevStack("another-worktree");
  await saveLogin();
  await expect(listWorkspaces()).rejects.toMatchObject({
    code: "LOCAL_ENDPOINT_MISMATCH",
    message: expect.stringContaining("belongs to another worktree"),
  });
  expect(requests).toEqual([]);
});

it("says how to create a persona that does not exist yet", async () => {
  await runDevStack();
  await expect(listWorkspaces()).rejects.toMatchObject({ code: "PERSONA_NOT_SEEDED" });
  expect(requests).toEqual([]);
});
