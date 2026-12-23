import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  checkFileForHardcodedSecrets,
  scanHardcodedSecrets,
} from "./secrets";

const FAKE_CF_ACCOUNT = createHash("md5").update("not a real account").digest("hex");

it("catches hardcoded 32-char Cloudflare account_id literals in scripts, wrangler configs and source files", () => {
  expect(
    checkFileForHardcodedSecrets(
      "scripts/d1-remote-migrations.ts",
      `const accountId =\n  process.env.CLOUDFLARE_ACCOUNT_ID ??\n  config.account_id ??\n  "${FAKE_CF_ACCOUNT}";\n`,
    ),
  ).toEqual([
    expect.stringContaining("hardcoded Cloudflare account_id literal"),
  ]);

  expect(
    checkFileForHardcodedSecrets(
      "apps/api/wrangler.jsonc",
      `{\n  "name": "api",\n  "account_id": "${FAKE_CF_ACCOUNT}"\n}\n`,
    ),
  ).toEqual([
    expect.stringContaining("hardcoded Cloudflare account_id literal"),
  ]);

  expect(
    checkFileForHardcodedSecrets(
      "apps/api/src/index.ts",
      `const accountId = "${FAKE_CF_ACCOUNT}";\n`,
    ),
  ).toEqual([
    expect.stringContaining("hardcoded Cloudflare account_id literal"),
  ]);
});

it("catches live provider secrets and allows placeholder IDs, env vars and op:// references", () => {
  const fakeStripe = ["sk", "live", "AbCdEfGhIjKlMnOpQrStUvWx"].join("_");
  expect(
    checkFileForHardcodedSecrets(
      "apps/api/src/billing.ts",
      `const key = "${fakeStripe}";`,
    ),
  ).toEqual([expect.stringContaining("Stripe live secret key")]);

  expect(
    checkFileForHardcodedSecrets(
      "apps/api/wrangler.jsonc",
      `{\n  "kv_namespaces": [{ "id": "00000000000000000000000000000001" }]\n}\n`,
    ),
  ).toEqual([]);

  expect(
    checkFileForHardcodedSecrets(
      "scripts/provision.ts",
      `const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();\nconst secret = "op://api-keys/Cloudflare/token";\n`,
    ),
  ).toEqual([]);
});

it("scans a repository fixture while skipping test files and migrations", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "agent-kit-secrets-"));
  try {
    await mkdir(join(fixture, "scripts"), { recursive: true });
    await mkdir(join(fixture, "packages/db/migrations/postgres"), {
      recursive: true,
    });
    await writeFile(
      join(fixture, "scripts/provision.ts"),
      `const accountId = "${FAKE_CF_ACCOUNT}";\n`,
    );
    await writeFile(
      join(fixture, "scripts/provision.test.ts"),
      `const accountId = "${FAKE_CF_ACCOUNT}";\n`,
    );
    await writeFile(
      join(fixture, "packages/db/migrations/postgres/snapshot.json"),
      `{"account_id": "${FAKE_CF_ACCOUNT}"}\n`,
    );

    const failures = await scanHardcodedSecrets(fixture);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("scripts/provision.ts:1:");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
