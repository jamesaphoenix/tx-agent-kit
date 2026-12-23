import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sourceEnvScript = join(repoRoot, "scripts/lib/source-env.sh");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("source-env.sh safe KEY=VALUE loading and vault-scoped caching", () => {
  it("preserves query ampersands in Postgres URLs and never executes command substitution or shell metacharacters", () => {
    const work = makeTempDir("tx-source-env-safe-");
    const envFile = join(work, ".env.safe");
    const pwnMarker = join(work, "pwned-marker");
    const backtickMarker = join(work, "backtick-marker");
    const semicolonMarker = join(work, "semicolon-marker");

    const pgUrl =
      "postgres://u:p@h:5432/db?sslmode=require&options=-c%20search_path%3Dcontrol";
    const subshellVal = `$(touch ${pwnMarker})`;
    const backtickVal = `\`touch ${backtickMarker}\``;
    const semicolonVal = `foo; touch ${semicolonMarker}`;

    writeFileSync(
      envFile,
      [
        "# Comment line with op://vault/ignored",
        "",
        `POSTGRES_CONTROL_DB_URL=${pgUrl}`,
        `SECRET=${subshellVal}`,
        `BACKTICK_SECRET="${backtickVal}"`,
        `SEMICOLON_SECRET='${semicolonVal}'`,
        `export EXPORTED_KEY="quoted value with $HOME literal"`,
        "EMPTY_VALUE=",
        'EMPTY_DOUBLE=""',
        "EMPTY_SINGLE=''",
      ].join("\n") + "\n",
    );

    const out = execFileSync(
      "bash",
      [
        "-c",
        `source "${sourceEnvScript}"
__load_env_file_safely "${envFile}"
printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s' \\
  "$POSTGRES_CONTROL_DB_URL" \\
  "$SECRET" \\
  "$BACKTICK_SECRET" \\
  "$SEMICOLON_SECRET" \\
  "$EXPORTED_KEY" \\
  "[$EMPTY_VALUE]" \\
  "[$EMPTY_DOUBLE]" \\
  "[$EMPTY_SINGLE]"`,
      ],
      { encoding: "utf8" },
    );

    expect(out.split("\n")).toEqual([
      pgUrl,
      subshellVal,
      backtickVal,
      semicolonVal,
      "quoted value with $HOME literal",
      "[]",
      "[]",
      "[]",
    ]);
    expect(existsSync(pwnMarker)).toBe(false);
    expect(existsSync(backtickMarker)).toBe(false);
    expect(existsSync(semicolonMarker)).toBe(false);
  });

  it("rejects invalid variable names, lines missing '=', and unterminated quotes", () => {
    const work = makeTempDir("tx-source-env-invalid-");
    const cases = [
      { name: "bad-key", content: "123INVALID=value\n" },
      { name: "missing-eq", content: "NOT_AN_ASSIGNMENT\n" },
      { name: "unterminated-double", content: 'SECRET="unterminated\n' },
      { name: "unterminated-single", content: "SECRET='unterminated\n" },
    ];

    for (const tc of cases) {
      const file = join(work, tc.name);
      writeFileSync(file, tc.content);
      expect(() =>
        execFileSync(
          "bash",
          [
            "-c",
            `source "${sourceEnvScript}" && __load_env_file_safely "${file}"`,
          ],
          { stdio: "pipe" },
        ),
      ).toThrow();
    }
  });

  it("asks 1Password again when OP_VAULT names another vault", () => {
    const work = makeTempDir("tx-source-env-vault-cache-");
    const cacheDir = join(work, "cache");
    const fakeBin = join(work, "bin");
    const countFile = join(work, "op-count.txt");
    const envFile = join(work, ".env.template");

    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(countFile, "0");
    writeFileSync(
      envFile,
      "POSTGRES_CONTROL_DB_URL=op://${OP_VAULT}/staging/POSTGRES_CONTROL_DB_URL\n",
    );

    const fakeOp = join(fakeBin, "op");
    writeFileSync(
      fakeOp,
      `#!/usr/bin/env bash
set -euo pipefail
count="$(cat "${countFile}")"
echo "$((count + 1))" > "${countFile}"
out=""
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "-o" ]]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
printf 'POSTGRES_CONTROL_DB_URL=postgres://u:pw@db:5432/%s?sslmode=require&options=-c%%20search_path%%3Dcontrol\\n' "\${OP_VAULT:-none}" > "$out"
`,
    );
    chmodSync(fakeOp, 0o755);

    const runWith = (vault: string) =>
      execFileSync(
        "bash",
        [
          "-c",
          `source "${sourceEnvScript}" && source_env "${envFile}" && printf '%s' "$POSTGRES_CONTROL_DB_URL"`,
        ],
        {
          env: {
            ...process.env,
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            OP_SERVICE_ACCOUNT_TOKEN: "test-token",
            OP_VAULT: vault,
            TX_SOURCE_ENV_CACHE_DIR: cacheDir,
            TX_SOURCE_ENV_CACHE_TTL_SECONDS: "28800",
          },
          encoding: "utf8",
        },
      );

    expect(runWith("vault-a")).toBe(
      "postgres://u:pw@db:5432/vault-a?sslmode=require&options=-c%20search_path%3Dcontrol",
    );
    expect(readFileSync(countFile, "utf8").trim()).toBe("1");

    // The same vault comes from the cache.
    expect(runWith("vault-a")).toBe(
      "postgres://u:pw@db:5432/vault-a?sslmode=require&options=-c%20search_path%3Dcontrol",
    );
    expect(readFileSync(countFile, "utf8").trim()).toBe("1");

    expect(runWith("vault-b")).toBe(
      "postgres://u:pw@db:5432/vault-b?sslmode=require&options=-c%20search_path%3Dcontrol",
    );
    expect(readFileSync(countFile, "utf8").trim()).toBe("2");
  });

  it.each([
    `first # $HOME \${HOME} "double" 'single' \`back\` C:\\new = %24 last `,
    `"quoted"`,
    `'quoted'`,
    `" starts with a quote`,
  ])("hands on the secret %s as it is, also from its cache", (secret) => {
    const work = makeTempDir("tx-source-env-exact-");
    const envFile = join(work, ".env.template");
    writeFileSync(envFile, "AUTH_SECRET=op://vault/staging/AUTH_SECRET\n");
    writeFileSync(
      join(work, "op"),
      `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
const template = readFileSync(process.argv.includes("-i") ? option("-i") : 0, "utf8");
writeFileSync(option("-o"), template.replace(/op:[\\w/]+/, () => process.env.SECRET));
`,
      { mode: 0o755 },
    );
    const load = `source_env "${envFile}" && printf '%s\\n' "$AUTH_SECRET"`;
    const out = execFileSync(
      "bash",
      ["-c", `source "${sourceEnvScript}" && ${load} && SECRET=changed && ${load}`],
      {
        env: {
          ...process.env,
          PATH: `${work}:${process.env.PATH ?? ""}`,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          SECRET: secret,
          TX_SOURCE_ENV_CACHE_DIR: join(work, "cache"),
        },
        encoding: "utf8",
      },
    );
    expect(out).toBe(`${secret}\n${secret}\n`);
  });

  it("does not look up a reference that is commented out", () => {
    const work = makeTempDir("tx-source-env-comment-");
    const envFile = join(work, ".env.template");
    writeFileSync(
      envFile,
      `# SENTRY_DSN=op://vault/staging/SENTRY_DSN
  # Indented: op://vault/staging/SENTRY_DSN
AUTH_SECRET=op://vault/staging/AUTH_SECRET
`,
    );
    // The real one knows no comments either, and fails when one field is missing.
    writeFileSync(
      join(work, "op"),
      `#!/usr/bin/env bash
template="$(cat)"
[[ "$template" != *SENTRY_DSN* ]] || { echo "no such field" >&2; exit 1; }
printf '%s\n' "\${template/op:*AUTH_SECRET/resolved}" > "$3"
`,
      { mode: 0o755 },
    );
    const out = execFileSync(
      "bash",
      ["-c", `source "${sourceEnvScript}" && source_env "${envFile}" && printf '%s' "$AUTH_SECRET"`],
      {
        env: {
          ...process.env,
          PATH: `${work}:${process.env.PATH ?? ""}`,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          TX_SOURCE_ENV_NO_CACHE: "1",
        },
        encoding: "utf8",
      },
    );
    expect(out).toBe("resolved");
  });

  it("can parse deploy/env/staging.env.template and prod.env.template with literal fallback without syntax errors", () => {
    for (const file of [
      join(repoRoot, "deploy/env/staging.env.template"),
      join(repoRoot, "deploy/env/prod.env.template"),
    ]) {
      const out = execFileSync(
        "bash",
        [
          "-c",
          `source "${sourceEnvScript}" && SOURCE_ENV_ALLOW_LITERAL_OP=1 source_env "${file}" 2>/dev/null && printf '%s|%s|%s' "$ENVIRONMENT" "$TRUST_PROXY" "$TEMPORAL_ENABLED"`,
        ],
        { encoding: "utf8" },
      );
      const expectedEnv = file.includes("staging") ? "staging" : "prod";
      expect(out).toBe(`${expectedEnv}|1|false`);
    }
  });
});
