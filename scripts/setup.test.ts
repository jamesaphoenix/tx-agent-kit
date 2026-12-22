import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  mergeSecretTemplate,
  resolveSetup,
  runDeployedDoctor,
  secretTemplateReference,
  setupChecklist,
  syncExecution,
  validateNative,
} from "./setup-lib";

const config = { version: 1 as const, temporal: null, environments: {} };

describe("guided setup", () => {
  it("returns machine readable questions without silently deciding", () => {
    expect(resolveSetup(config, {}).missing).toEqual(["temporal"]);
  });

  it("accepts explicit agent choices and resumes saved decisions", () => {
    const result = resolveSetup(config, { temporal: false });
    expect(result).toMatchObject({
      database: "postgres",
      temporal: false,
      missing: [],
    });
    expect(resolveSetup({ ...config, temporal: true }, {}).temporal).toBe(true);
  });

  it("guides humans and agents through Postgres and optional Temporal dependencies", () => {
    expect(setupChecklist(true).join(" ")).toContain("direct/session");
    expect(setupChecklist(true).join(" ")).toContain("Temporal namespace");
    expect(setupChecklist(false).join(" ")).not.toContain("Temporal namespace");
  });
});

it("persists execution.config.json and updates AGENTS.md execution block", async () => {
  const root = await mkdtemp(join(tmpdir(), "node-setup-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "# Project\n");
    const execution = { version: 1 as const, temporal: true, environments: {} };
    await syncExecution(root, execution);
    const saved = JSON.parse(
      await readFile(join(root, "execution.config.json"), "utf8"),
    );
    expect(saved.temporal).toBe(true);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain(
      "Temporal decision: enabled",
    );

    await syncExecution(root, { ...execution, temporal: false });
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain(
      "Temporal decision: disabled",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects secret-bearing endpoints and requires TLS for Temporal credentials", () => {
  const base = {
    address: "temporal.example.test:7233",
    namespace: "test",
    queuePrefix: "demo-local",
    auth: "api-key" as const,
    tls: false,
    dispatcherUrl: "https://user:secret@example.test",
    apiUrl: "https://app.example.test",
    recoverySeconds: 60,
  };
  expect(validateNative(base, "prod")).toContain(
    "Temporal credentials require TLS",
  );
  expect(validateNative(base, "prod")).toContain(
    "dispatcherUrl must be HTTPS (loopback HTTP is allowed locally)",
  );
});

it("resumes numeric Postgres secret fields, keeps full POSTGRES_* 1Password field names, and preserves customised 1Password references", () => {
  expect(
    secretTemplateReference("tx-agent-kit", "staging", "POSTGRES_CONTROL_DB_URL"),
  ).toBe(
    "POSTGRES_CONTROL_DB_URL=op://tx-agent-kit-services/staging/POSTGRES_CONTROL_DB_URL",
  );
  expect(
    secretTemplateReference("tx-agent-kit", "prod", "POSTGRES_SHARD_0_URL"),
  ).toBe(
    "POSTGRES_SHARD_0_URL=op://tx-agent-kit-services/prod/POSTGRES_SHARD_0_URL",
  );
  expect(
    secretTemplateReference("tx-agent-kit", "prod", "POSTGRES_SHARD_1_URL"),
  ).toBe(
    "POSTGRES_SHARD_1_URL=op://tx-agent-kit-services/prod/POSTGRES_SHARD_1_URL",
  );

  const existing = "POSTGRES_SHARD_0_URL=op://custom/dev/SHARD_0\n";
  expect(
    mergeSecretTemplate(existing, [
      "POSTGRES_SHARD_0_URL=op://default/dev/POSTGRES_SHARD_0_URL",
      "NATIVE_BRIDGE_SECRET=op://default/dev/NATIVE_BRIDGE_SECRET",
    ]),
  ).toBe(existing + "NATIVE_BRIDGE_SECRET=op://default/dev/NATIVE_BRIDGE_SECRET\n");
  expect(() =>
    mergeSecretTemplate("NATIVE_BRIDGE_SECRET=plaintext\n", []),
  ).toThrow("only op://");
});

// `op inject` only fills in what a template lists, so a setting left out here is silently unset.
it.each([
  ".env.example",
  "deploy/env/staging.env.template",
  "deploy/env/prod.env.template",
])("%s lists every Stripe setting the API reads", async (path) => {
  const read = (file: string) =>
    readFile(join(import.meta.dirname, "..", file), "utf8");
  const settings = (await read("apps/api/src/configuration.ts")).match(
    /\bSTRIPE_[A-Z_]+/g,
  );
  const listed = (await read(path)).match(/^STRIPE_[A-Z_]+(?==)/gm);
  expect(listed).toEqual(expect.arrayContaining([...new Set(settings)]));
});

describe("deployed setup doctor (staging / prod)", () => {
  it("validates deploy/env/<env>.env.template, required env vars, plane separation, and --connect SELECT 1 probes with password redaction", async () => {
    const root = await mkdtemp(join(tmpdir(), "setup-deployed-doctor-"));
    try {
      await mkdir(join(root, "deploy/env"), { recursive: true });
      await writeFile(
        join(root, "deploy/env/staging.env.template"),
        [
          "ENVIRONMENT=staging",
          "PORT=4000",
          "HOST=0.0.0.0",
          "APP_URL=op://vault/staging/APP_URL",
          "POSTGRES_CONTROL_DB_URL=op://vault/staging/POSTGRES_CONTROL_DB_URL",
          "POSTGRES_SHARD_0_URL=op://vault/staging/POSTGRES_SHARD_0_URL",
          "POSTGRES_SHARD_1_URL=op://vault/staging/POSTGRES_SHARD_1_URL",
          "AUTH_SECRET=op://vault/staging/AUTH_SECRET",
        ].join("\n") + "\n",
      );

      // Missing env vars must fail doctor.
      const missingReport = await runDeployedDoctor(root, "staging", {
        env: {},
      });
      expect(missingReport.ok).toBe(false);
      expect(
        missingReport.checks.find((c) => c.id === "env-template")?.status,
      ).toBe("pass");
      expect(
        missingReport.checks.find((c) => c.id === "env-auth-secret")?.status,
      ).toBe("fail");

      // Valid env + --connect runs SELECT 1 probes and redacts Postgres passwords in every message.
      const probed: string[] = [];
      const secretPw = "ultra-secret-staging-pw-999";
      const connectedReport = await runDeployedDoctor(root, "staging", {
        connect: true,
        env: {
          POSTGRES_CONTROL_DB_URL: `postgres://app:${secretPw}@db.internal:5432/control_db`,
          POSTGRES_SHARD_0_URL: `postgres://app:${secretPw}@db.internal:5432/shard_0`,
          POSTGRES_SHARD_1_URL: `postgres://app:${secretPw}@db.internal:5432/shard_1`,
          AUTH_SECRET: "a".repeat(48),
          APP_URL: "https://staging.example.test",
        },
        probePostgres: async (url) => {
          probed.push(url);
          return { ok: true };
        },
      });
      expect(connectedReport.ok).toBe(true);
      expect(probed).toHaveLength(3);
      const serialized = JSON.stringify(connectedReport);
      expect(serialized).not.toContain(secretPw);
      expect(serialized).toContain("postgres://app:***@db.internal:5432/control_db");

      // Probe failure must fail doctor and redact any embedded credentials in error text.
      const failedProbeReport = await runDeployedDoctor(root, "staging", {
        connect: true,
        env: {
          POSTGRES_CONTROL_DB_URL: `postgres://app:${secretPw}@db.internal:5432/control_db`,
          POSTGRES_SHARD_0_URL: `postgres://app:${secretPw}@db.internal:5432/shard_0`,
          POSTGRES_SHARD_1_URL: `postgres://app:${secretPw}@db.internal:5432/shard_1`,
          AUTH_SECRET: "a".repeat(48),
          APP_URL: "https://staging.example.test",
        },
        probePostgres: async (url) =>
          url.endsWith("/shard_1")
            ? { ok: false, message: `connect failed for ${url}` }
            : { ok: true },
      });
      expect(failedProbeReport.ok).toBe(false);
      expect(JSON.stringify(failedProbeReport)).not.toContain(secretPw);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
