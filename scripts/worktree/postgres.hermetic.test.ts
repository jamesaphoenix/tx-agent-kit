import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import { Pool } from "pg";
import { lock } from "proper-lockfile";
import { afterAll, beforeAll, expect, it } from "vitest";
import { migratePostgres } from "../postgres-migrations";
import {
  ensureWorktreeContext,
  type WorktreeContext,
} from "./context";
import { stopSharedInfrastructure } from "./infra";
import { git } from "./lifecycle";
import {
  ensureWorktreePostgres,
  readWorktreePostgres,
  removeWorktreePostgres,
  type WorktreePostgres,
} from "./postgres";

const exec = promisify(execFile);
const source = process.cwd();

interface WorktreeFixture {
  root: string;
  context: WorktreeContext;
  postgres: WorktreePostgres;
}

let repoRoot = "";
const fixtures: WorktreeFixture[] = [];

beforeAll(async () => {
  repoRoot = await mkdtemp(join(tmpdir(), "tx-agent-kit-hermetic-"));
  await git(repoRoot, ["init", "-b", "main"]);
  await git(repoRoot, ["config", "user.email", "test@example.test"]);
  await git(repoRoot, ["config", "user.name", "Test"]);
  await writeFile(join(repoRoot, ".gitignore"), "state/\n.worktrees/\n");
  await git(repoRoot, ["add", "."]);
  await git(repoRoot, ["commit", "-m", "init"]);

  const paths = [
    join(repoRoot, ".worktrees/alpha"),
    join(repoRoot, ".worktrees/beta"),
  ];
  for (const [index, path] of paths.entries()) {
    await git(repoRoot, ["worktree", "add", "-b", `wt-${index}`, path]);
  }

  const contexts = await Promise.all(
    paths.map((path) => ensureWorktreeContext(path)),
  );

  // Race concurrent setup on both worktrees against the shared Postgres container.
  const provisioned = await Promise.all(
    paths.map(async (path) => {
      const [first, second] = await Promise.all([
        ensureWorktreePostgres(path),
        ensureWorktreePostgres(path),
      ]);
      expect(first.urls).toEqual(second.urls);
      for (const binding of ["CONTROL_DB", "SHARD_0", "SHARD_1"] as const) {
        await migratePostgres(
          first.urls[binding],
          binding === "CONTROL_DB" ? "control" : "tenant",
          source,
        );
      }
      return first;
    }),
  );

  for (let index = 0; index < paths.length; index++) {
    fixtures.push({
      root: paths[index],
      context: contexts[index],
      postgres: provisioned[index],
    });
  }
});

afterAll(async () => {
  for (const fixture of fixtures) {
    await removeWorktreePostgres(fixture.root).catch(() => {});
  }
  if (repoRoot) {
    await stopSharedInfrastructure(repoRoot).catch(() => {});
    const server = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.NullOr(Schema.Struct({ container: Schema.String })),
      ),
    )(
      await readFile(join(repoRoot, "state/shared/postgres.json"), "utf8").catch(
        () => "null",
      ),
    );
    if (server) {
      await exec("docker", ["rm", "-fv", server.container]).catch(() => {});
    }
    await rm(repoRoot, { recursive: true, force: true });
  }
});

it("provisions isolated roles, schemas, prefixes, and ports on one shared Postgres container", async () => {
  const [alpha, beta] = fixtures;
  expect(alpha).toBeDefined();
  expect(beta).toBeDefined();
  expect(alpha.postgres.container).toBe(beta.postgres.container);
  expect(alpha.context.prefix).not.toBe(beta.context.prefix);
  expect(alpha.context.schema).not.toBe(beta.context.schema);

  const allPorts = fixtures.flatMap((fixture) =>
    Object.values(fixture.context.ports).filter(
      (port): port is number => typeof port === "number",
    ),
  );
  expect(new Set(allPorts).size).toBe(allPorts.length);
  expect(alpha.context.ports.devtoolsMcp).toBeTypeOf("number");
  expect(beta.context.ports.devtoolsMcp).toBeTypeOf("number");

  // Concurrent inserts with identical primary keys stay isolated per schema.
  await Promise.all(
    fixtures.map(async (fixture) => {
      const pool = new Pool({ connectionString: fixture.postgres.urls.SHARD_0 });
      try {
        await pool.query(
          "INSERT INTO domain_events(id,tenant_id,type,payload,created_at) VALUES ('same','same','feature.created',$1,1)",
          [JSON.stringify({ owner: fixture.context.id })],
        );
      } finally {
        await pool.end();
      }
    }),
  );

  for (const fixture of fixtures) {
    const pool = new Pool({ connectionString: fixture.postgres.urls.SHARD_0 });
    try {
      const scope = await pool.query<{ scope: string }>(
        "SELECT current_schema() AS scope",
      );
      expect(scope.rows[0]?.scope).toBe(fixture.context.schema);
      const row = await pool.query<{ payload: { owner: string } }>(
        "SELECT payload FROM domain_events WHERE id='same'",
      );
      expect(row.rows[0]?.payload.owner).toBe(fixture.context.id);
    } finally {
      await pool.end();
    }
  }

  // Role permissions deny cross-schema reads across sibling worktrees.
  const alphaPool = new Pool({ connectionString: alpha.postgres.urls.SHARD_0 });
  try {
    await expect(
      alphaPool.query(`SELECT * FROM "${beta.context.schema}".domain_events`),
    ).rejects.toThrow("permission denied");
  } finally {
    await alphaPool.end();
  }
});

it("refuses shared infrastructure stop during active work and retains data across restart", async () => {
  const [alpha] = fixtures;
  const runtimePath = join(alpha.root, "state/runtime.json");
  await writeFile(
    runtimePath,
    JSON.stringify({
      root: alpha.context.root,
      pid: process.pid,
      api: `http://127.0.0.1:${alpha.context.ports.api}`,
      web: `http://localhost:${alpha.context.ports.web}`,
    }),
  );
  try {
    await expect(stopSharedInfrastructure(repoRoot)).rejects.toThrow(
      "active worktree",
    );
  } finally {
    await rm(runtimePath, { force: true });
  }

  const release = await lock(join(alpha.root, "state"), { realpath: false });
  try {
    await expect(stopSharedInfrastructure(repoRoot)).rejects.toThrow("CLI/setup");
  } finally {
    await release();
  }

  await stopSharedInfrastructure(repoRoot);
  const restarted = await ensureWorktreePostgres(alpha.root);
  alpha.postgres = restarted;
  fixtures[1].postgres = await ensureWorktreePostgres(fixtures[1].root);
  const pool = new Pool({ connectionString: restarted.urls.SHARD_0 });
  try {
    const result = await pool.query(
      "SELECT 1 FROM domain_events WHERE id='same'",
    );
    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
});

it("recovers interrupted worktree and shared Postgres metadata without losing rows", async () => {
  const [alpha] = fixtures;
  const worktreeFile = join(alpha.root, "state/worktree-postgres.json");
  const worktreeBefore = await readFile(worktreeFile, "utf8");
  await rm(worktreeFile);
  try {
    const resumed = await ensureWorktreePostgres(alpha.root);
    const pool = new Pool({ connectionString: resumed.urls.SHARD_0 });
    try {
      const result = await pool.query(
        "SELECT 1 FROM domain_events WHERE id='same'",
      );
      expect(result.rowCount).toBe(1);
    } finally {
      await pool.end();
    }
  } finally {
    await writeFile(worktreeFile, worktreeBefore, { mode: 0o600 });
  }

  const sharedFile = join(repoRoot, "state/shared/postgres.json");
  const sharedBefore = await readFile(sharedFile, "utf8");
  await rm(sharedFile);
  try {
    const resumed = await ensureWorktreePostgres(alpha.root);
    const pool = new Pool({ connectionString: resumed.urls.SHARD_0 });
    try {
      const result = await pool.query(
        "SELECT 1 FROM domain_events WHERE id='same'",
      );
      expect(result.rowCount).toBe(1);
    } finally {
      await pool.end();
    }
  } finally {
    await writeFile(sharedFile, sharedBefore, { mode: 0o600 });
  }
});

it("removes one worktree's Postgres schemas without impacting sibling worktrees", async () => {
  const [alpha, beta] = fixtures;
  await removeWorktreePostgres(beta.root);
  expect(await readWorktreePostgres(beta.root)).toBeUndefined();

  const pool = new Pool({ connectionString: alpha.postgres.urls.SHARD_0 });
  try {
    const result = await pool.query(
      "SELECT 1 FROM domain_events WHERE id='same'",
    );
    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
});
