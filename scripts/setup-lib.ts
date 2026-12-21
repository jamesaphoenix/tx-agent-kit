import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { Prompt } from "effect/cli";
import { NodeServices } from "@effect/platform-node";
import { Pool } from "pg";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import {
  redactDatabaseUrl,
  redactDatabaseUrlsInText,
} from "@tx-agent-kit/local-runtime";
import {
  connectionVariables,
  postgresBindings,
  resolvePostgresConnections,
  type PostgresBinding,
} from "./postgres-connections";

const EnvironmentSchema = Schema.Literals(["local", "staging", "prod"]);
export type Environment = typeof EnvironmentSchema.Type;
export const isEnvironment = Schema.is(EnvironmentSchema);
const NativeAuthSchema = Schema.Literals(["none", "api-key", "mtls"]);
export const isNativeAuth = Schema.is(NativeAuthSchema);
const NativeConfigurationSchema = Schema.Struct({
  address: Schema.String,
  namespace: Schema.String,
  tls: Schema.Boolean,
  auth: NativeAuthSchema,
  dispatcherUrl: Schema.String,
  apiUrl: Schema.String,
  queuePrefix: Schema.String,
  recoverySeconds: Schema.Number,
});

export interface NativeConfiguration {
  address: string;
  namespace: string;
  tls: boolean;
  auth: typeof NativeAuthSchema.Type;
  dispatcherUrl: string;
  apiUrl: string;
  queuePrefix: string;
  recoverySeconds: number;
}

export interface ExecutionConfiguration {
  version: 1;
  temporal: boolean | null;
  environments: Partial<Record<Environment, NativeConfiguration>>;
}

const decodeExecution = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      temporal: Schema.NullOr(Schema.Boolean),
      environments: Schema.Struct({
        local: Schema.optionalKey(NativeConfigurationSchema),
        staging: Schema.optionalKey(NativeConfigurationSchema),
        prod: Schema.optionalKey(NativeConfigurationSchema),
      }),
    }),
  ),
);

export const emptyExecution = (): ExecutionConfiguration => ({
  version: 1,
  temporal: null,
  environments: {},
});

export async function readExecution(
  root: string,
): Promise<ExecutionConfiguration> {
  let text: string;
  try {
    text = await readFile(join(root, "execution.config.json"), "utf8");
  } catch (error) {
    if (causeCode(error) === "ENOENT") return emptyExecution();
    throw error;
  }
  const value = decodeExecution(text);
  if (Option.isNone(value)) throw new Error("Invalid execution.config.json");
  return {
    version: value.value.version,
    temporal: value.value.temporal,
    environments: { ...value.value.environments },
  };
}

export function resolveSetup(
  execution: ExecutionConfiguration,
  flags: { temporal?: boolean },
) {
  const temporal = flags.temporal ?? execution.temporal;
  return {
    database: "postgres" as const,
    temporal,
    missing: temporal === null ? ["temporal"] : [],
  };
}

export function setupChecklist(temporal: boolean): string[] {
  return [
    "For local Postgres run pnpm infra:ensure to provision shared infrastructure, isolated worktree schemas, and migrations (docs/WORKTREES.md, docs/DATABASE.md).",
    "Local infra:ensure applies migrations. Run pnpm db:migrate staging or pnpm db:migrate prod for deployed Postgres databases.",
    ...(temporal
      ? [
          "Use an externally provisioned Temporal namespace. Configure endpoint, TLS, and authentication; this repository does not create the Temporal service.",
          "Local workers reuse managed worktree Postgres connections. Staging and prod hosts need direct/session Postgres URLs for LISTEN/NOTIFY.",
          "Populate the referenced 1Password fields in .env.temporal.dev/staging/prod, including NATIVE_BRIDGE_SECRET and direct Postgres credentials.",
          "Start the local stack with op run --env-file=.env.temporal.dev -- pnpm dev and start the Temporal worker process with pnpm start:worker.",
        ]
      : []),
    "Configure app authentication and provider secrets via 1Password templates, then deploy via Docker Compose and verify /health (docs/DEPLOYMENT.md).",
  ];
}

export function validateNative(
  configuration: NativeConfiguration,
  environment: Environment,
): string[] {
  const errors: string[] = [];
  if (!/^[a-zA-Z0-9.:[\]-]+:\d+$/.test(configuration.address)) {
    errors.push("Temporal address must be host:port");
  }
  if (
    !configuration.namespace ||
    !/^[a-zA-Z0-9_.-]+$/.test(configuration.queuePrefix)
  ) {
    errors.push("Set namespace and a safe queue prefix");
  }
  if (
    !["none", "api-key", "mtls"].includes(configuration.auth) ||
    typeof configuration.tls !== "boolean"
  ) {
    errors.push("Choose authentication and TLS");
  }
  if (configuration.auth !== "none" && !configuration.tls) {
    errors.push("Temporal credentials require TLS");
  }
  for (const [name, value] of [
    ["dispatcherUrl", configuration.dispatcherUrl],
    ["apiUrl", configuration.apiUrl],
  ]) {
    try {
      const url = new URL(value);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.protocol !== "https:" &&
          !(
            environment === "local" &&
            url.protocol === "http:" &&
            ["localhost", "127.0.0.1"].includes(url.hostname)
          ))
      ) {
        errors.push(`${name} must be HTTPS (loopback HTTP is allowed locally)`);
      }
    } catch {
      errors.push(`Set a valid ${name}`);
    }
  }
  if (
    !Number.isSafeInteger(configuration.recoverySeconds) ||
    configuration.recoverySeconds < 60
  ) {
    errors.push("Recovery interval must be at least 60 seconds");
  }
  return errors;
}

export async function syncExecution(
  root: string,
  execution: ExecutionConfiguration,
) {
  await writeFile(
    join(root, "execution.config.json"),
    JSON.stringify(execution, null, 2) + "\n",
  );
  const path = join(root, "AGENTS.md");
  let agents = await readFile(path, "utf8");
  const block = `<!-- execution:decision:start -->\nTemporal decision: ${execution.temporal === null ? "undecided" : execution.temporal ? "enabled" : "disabled"}.\nWorker types when enabled: rendering, agent-runtime. Temporal service is externally provisioned.\n<!-- execution:decision:end -->`;
  agents = agents.includes("<!-- execution:decision:start -->")
    ? agents.replace(
        /<!-- execution:decision:start -->[\s\S]*?<!-- execution:decision:end -->/,
        block,
      )
    : agents + "\n## Native execution choice\n\n" + block + "\n";
  await writeFile(path, agents);
}

export function secretTemplateReference(
  projectSlug: string,
  target: string,
  key: string,
): string {
  return `${key}=op://${projectSlug}-services/${target}/${key}`;
}

export function mergeSecretTemplate(existing: string, references: string[]) {
  if (
    existing
      .split("\n")
      .some(
        (line) =>
          line.trim() &&
          !line.trim().startsWith("#") &&
          !/^[A-Z][A-Z0-9_]*=op:\/\//.test(line),
      )
  ) {
    throw new Error("Secret templates must contain only op:// references");
  }
  const additions = references.filter(
    (line) =>
      !existing
        .split("\n")
        .some((old) => old.startsWith(line.split("=")[0] + "=")),
  );
  return (
    existing +
    (existing && !existing.endsWith("\n") ? "\n" : "") +
    additions.join("\n") +
    (additions.length ? "\n" : "")
  );
}

const runInteractivePrompt = <A>(prompt: Prompt.Prompt<A>): Promise<A> =>
  Prompt.run(prompt)
    .pipe(
      Effect.result,
      Effect.provide(NodeServices.layer),
      Effect.runPromise,
    )
    .then((result) => {
      if (result._tag === "Success") return result.success;
      console.error("Setup cancelled. No configuration was changed.");
      process.exit(130);
    });

/** Interactive Effect 4 CLI prompts for human setup; agents pass explicit flags. */
export const setupPrompts = {
  intro: () => {
    console.log("Project setup (Node.js + Postgres)");
  },
  observability(environment: string): Promise<string> {
    const choices =
      environment === "local"
        ? [
            { value: "console", title: "Console" },
            {
              value: "local",
              title: "Local Collector + Prometheus/Jaeger/Loki",
            },
            { value: "off", title: "Disable export" },
          ]
        : [
            {
              value: "gcp",
              title: "GCP via a Collector on your own hardware (recommended)",
            },
            { value: "off", title: "Disable export explicitly" },
          ];
    return runInteractivePrompt(
      Prompt.Select({
        message: "Observability backend",
        choices,
      }),
    );
  },
  temporal(): Promise<boolean> {
    return runInteractivePrompt(
      Prompt.Confirm({
        message:
          "Enable rendering and agent-runtime workers with an existing Temporal service?",
        initial: false,
      }),
    );
  },
  environment(): Promise<Environment> {
    return runInteractivePrompt(
      Prompt.Select({
        message: "Which environment are you configuring?",
        choices: [
          { value: "local" as const, title: "Local" },
          { value: "staging" as const, title: "Staging" },
          { value: "prod" as const, title: "Production" },
        ],
      }),
    );
  },
  async field(
    flag: string,
    message: string,
    defaultValue = "",
  ): Promise<string> {
    const choices =
      flag === "--tls"
        ? ["yes", "no"]
        : flag === "--auth"
          ? ["none", "api-key", "mtls"]
          : undefined;
    if (choices) {
      return runInteractivePrompt(
        Prompt.Select({
          message,
          choices: choices.map((value) => ({ value, title: value })),
        }),
      );
    }
    const value = await runInteractivePrompt(
      Prompt.String({
        message,
        ...(defaultValue ? { default: defaultValue } : {}),
        validate: (input) =>
          input.trim().length > 0
            ? Effect.succeed(input.trim())
            : Effect.fail("Provide a value"),
      }),
    );
    return value.trim();
  },
  complete(steps: string[]) {
    console.log("\nSetup checklist:");
    for (const [index, step] of steps.entries()) {
      console.log(`${index + 1}. ${step}`);
    }
    console.log(
      "\nChoices saved. Run pnpm run setup doctor to check readiness.",
    );
  },
};

export interface DeployedDoctorCheck {
  readonly id: string;
  readonly status: "pass" | "warn" | "fail";
  readonly message: string;
  readonly detail?: string | undefined;
}

export interface DeployedDoctorReport {
  readonly ok: boolean;
  readonly environment: "staging" | "prod";
  readonly root: string;
  readonly checks: readonly DeployedDoctorCheck[];
  readonly summary: {
    readonly pass: number;
    readonly warn: number;
    readonly fail: number;
  };
}

export type DeployedPostgresProbe = (
  connectionString: string,
) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;

const defaultDeployedPostgresProbe: DeployedPostgresProbe = async (
  connectionString,
) => {
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 5_000,
  });
  pool.on("error", () => {});
  try {
    await pool.query("SELECT 1");
    return { ok: true };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    return { ok: false, message: redactDatabaseUrlsInText(rawMessage) };
  } finally {
    await pool.end().catch(() => undefined);
  }
};

const REQUIRED_TEMPLATE_KEYS = [
  "ENVIRONMENT",
  "PORT",
  "HOST",
  "APP_URL",
  "POSTGRES_CONTROL_DB_URL",
  "POSTGRES_SHARD_0_URL",
  "POSTGRES_SHARD_1_URL",
  "AUTH_SECRET",
] as const;

export async function runDeployedDoctor(
  root: string,
  environment: "staging" | "prod",
  options?: {
    readonly connect?: boolean | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly probePostgres?: DeployedPostgresProbe | undefined;
  },
): Promise<DeployedDoctorReport> {
  const env = options?.env ?? process.env;
  const connect = options?.connect === true;
  const probePostgres = options?.probePostgres ?? defaultDeployedPostgresProbe;
  const checks: DeployedDoctorCheck[] = [];

  // 1. Check deploy/env/${environment}.env.template exists and declares required env contract.
  const templateRelPath = `deploy/env/${environment}.env.template`;
  const templatePath = join(root, templateRelPath);
  try {
    const templateText = await readFile(templatePath, "utf8");
    const missingTemplateKeys = REQUIRED_TEMPLATE_KEYS.filter(
      (key) => !new RegExp(`^${key}=`, "m").test(templateText),
    );
    if (missingTemplateKeys.length === 0) {
      checks.push({
        id: "env-template",
        status: "pass",
        message: `${templateRelPath} exists and declares the required env contract.`,
      });
    } else {
      checks.push({
        id: "env-template",
        status: "fail",
        message: `${templateRelPath} is missing required keys: ${missingTemplateKeys.join(", ")}.`,
      });
    }
  } catch {
    checks.push({
      id: "env-template",
      status: "fail",
      message: `${templateRelPath} is missing or unreadable.`,
    });
  }

  // 2. Validate required Postgres URLs (accepting POSTGRES_*_URL and *_DATABASE_URL aliases).
  const resolvedUrls: Partial<Record<PostgresBinding, string>> = {};
  for (const binding of postgresBindings) {
    const candidates = connectionVariables(binding);
    const matched = candidates.find((key) => {
      const value = env[key]?.trim();
      return value !== undefined && value.length > 0;
    });
    const rawValue = matched ? env[matched]?.trim() : undefined;
    const checkId = `env-postgres-${binding.toLowerCase().replaceAll("_", "-")}`;

    if (!rawValue) {
      checks.push({
        id: checkId,
        status: "fail",
        message: `Missing ${candidates.join(" / ")} for ${environment}.`,
        detail: `Inject via op run --env-file=${templateRelPath} -- pnpm run setup doctor --environment ${environment}.`,
      });
    } else if (rawValue.startsWith("op://")) {
      checks.push({
        id: checkId,
        status: "fail",
        message: `${matched} contains an unresolved 1Password reference.`,
        detail: "Inject secrets via op run before running doctor.",
      });
    } else if (!/^postgres(?:ql)?:\/\//.test(rawValue)) {
      checks.push({
        id: checkId,
        status: "fail",
        message: `${matched} is not a valid Postgres connection URL.`,
      });
    } else {
      resolvedUrls[binding] = rawValue;
      checks.push({
        id: checkId,
        status: "pass",
        message: `${matched} is configured (${redactDatabaseUrl(rawValue)}).`,
      });
    }
  }

  if (resolvedUrls.CONTROL_DB && resolvedUrls.SHARD_0 && resolvedUrls.SHARD_1) {
    try {
      resolvePostgresConnections(env);
      checks.push({
        id: "postgres-plane-separation",
        status: "pass",
        message:
          "Control plane and tenant shards resolve to distinct Postgres targets.",
      });
    } catch (error) {
      checks.push({
        id: "postgres-plane-separation",
        status: "fail",
        message: redactDatabaseUrlsInText(
          error instanceof Error ? error.message : String(error),
        ),
      });
    }
  }

  // 3. Validate AUTH_SECRET.
  const authSecret = env.AUTH_SECRET?.trim();
  if (!authSecret) {
    checks.push({
      id: "env-auth-secret",
      status: "fail",
      message: `Missing AUTH_SECRET for ${environment}.`,
    });
  } else if (authSecret.startsWith("op://")) {
    checks.push({
      id: "env-auth-secret",
      status: "fail",
      message: "AUTH_SECRET contains an unresolved 1Password reference.",
    });
  } else if (authSecret.length < 32) {
    checks.push({
      id: "env-auth-secret",
      status: "fail",
      message: "AUTH_SECRET must be at least 32 characters in deployed environments.",
    });
  } else {
    checks.push({
      id: "env-auth-secret",
      status: "pass",
      message: "AUTH_SECRET is configured.",
    });
  }

  // 4. Validate APP_URL.
  const appUrl = env.APP_URL?.trim();
  if (!appUrl) {
    checks.push({
      id: "env-app-url",
      status: "fail",
      message: `Missing APP_URL for ${environment}.`,
    });
  } else if (appUrl.startsWith("op://")) {
    checks.push({
      id: "env-app-url",
      status: "fail",
      message: "APP_URL contains an unresolved 1Password reference.",
    });
  } else {
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        checks.push({
          id: "env-app-url",
          status: "fail",
          message:
            "APP_URL must be an HTTPS origin without embedded credentials.",
        });
      } else {
        checks.push({
          id: "env-app-url",
          status: "pass",
          message: `APP_URL is configured (${parsed.origin}).`,
        });
      }
    } catch {
      checks.push({
        id: "env-app-url",
        status: "fail",
        message: "APP_URL is not a valid URL.",
      });
    }
  }

  // 5. Optional read-only SELECT 1 Postgres connectivity probes when --connect is passed.
  if (connect) {
    for (const binding of postgresBindings) {
      const url = resolvedUrls[binding];
      const checkId = `postgres-connect-${binding.toLowerCase().replaceAll("_", "-")}`;
      if (!url) {
        checks.push({
          id: checkId,
          status: "fail",
          message: `Cannot probe ${binding}: connection URL is missing or invalid.`,
        });
        continue;
      }
      const redacted = redactDatabaseUrl(url);
      const probe = await probePostgres(url);
      checks.push(
        probe.ok
          ? {
              id: checkId,
              status: "pass",
              message: `${binding} reachable via SELECT 1 (${redacted}).`,
            }
          : {
              id: checkId,
              status: "fail",
              message: `${binding} probe failed (${redacted}): ${redactDatabaseUrlsInText(probe.message)}`,
            },
      );
    }
  } else {
    checks.push({
      id: "postgres-connect",
      status: "warn",
      message:
        "Live Postgres connectivity probes skipped (pass --connect with injected secrets to run read-only SELECT 1 checks).",
    });
  }

  const pass = checks.filter((c) => c.status === "pass").length;
  const warn = checks.filter((c) => c.status === "warn").length;
  const fail = checks.filter((c) => c.status === "fail").length;

  return {
    ok: fail === 0,
    environment,
    root,
    checks,
    summary: { pass, warn, fail },
  };
}
