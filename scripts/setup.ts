import {
  configureObservability,
  readObservability,
  validateObservability,
  isTelemetryMode,
} from "./setup-observability";
import { stdin } from "node:process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import {
  LocalDoctor,
  LocalRuntimeLive,
  WorktreeState,
  redactDatabaseUrlsInText,
} from "@tx-agent-kit/local-runtime";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import { project } from "../project.config";
import { command } from "./process";
import {
  mergeSecretTemplate,
  readExecution,
  resolveSetup,
  runDeployedDoctor,
  secretTemplateReference,
  setupChecklist,
  setupPrompts,
  syncExecution,
  validateNative,
  isEnvironment,
  isNativeAuth,
  type NativeConfiguration,
} from "./setup-lib";

async function main() {
  const root = await Effect.runPromise(
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      return yield* state.repositoryRoot();
    }).pipe(Effect.provide(LocalRuntimeLive)),
  );
  process.chdir(root);
  const arguments_ = process.argv.slice(2);
  if (arguments_.includes("--help")) {
    arguments_.splice(0, arguments_.length, "help");
  }
  const action =
    arguments_[0] && !arguments_[0].startsWith("--")
      ? arguments_.shift()
      : "configure";
  const flags = new Map<string, string>();
  for (let index = 0; index < arguments_.length; index++) {
    const key = arguments_[index];
    if (["--json", "--non-interactive", "--connect"].includes(key)) {
      flags.set(key, "true");
    } else if (
      [
        "--observability",
        "--otel-endpoint",
        "--temporal",
        "--environment",
        "--address",
        "--namespace",
        "--tls",
        "--auth",
        "--dispatcher-url",
        "--api-url",
        "--queue-prefix",
        "--recovery-seconds",
      ].includes(key) &&
      arguments_[index + 1] &&
      !arguments_[index + 1].startsWith("--")
    ) {
      flags.set(key, arguments_[++index]);
    } else {
      throw new Error(
        `Unknown option or missing value: ${key}. Run pnpm run setup help.`,
      );
    }
  }

  const emit = <Value>(value: Value) =>
    console.log(
      flags.has("--json")
        ? JSON.stringify(value)
        : typeof value === "string"
          ? value
          : JSON.stringify(value, null, 2),
    );

  if (action === "help") {
    emit({
      usage: "pnpm run setup [configure|status|doctor] [options]",
      options: {
        "--observability":
          "console|local|gcp|off (gcp is recommended for staging/prod)",
        "--otel-endpoint": "Dedicated collector HTTPS origin",
        "--temporal": "yes|no",
        "--environment": "local|staging|prod",
        "--address": "Temporal host:port",
        "--namespace": "Existing namespace",
        "--tls": "yes|no",
        "--auth": "none|api-key|mtls",
        "--dispatcher-url": "HTTPS URL (loopback HTTP locally)",
        "--api-url": "Application URL",
        "--queue-prefix":
          "Project/environment prefix (local worktree suffix is automatic)",
        "--json": "Machine readable result, never prompt",
        "--non-interactive": "Never prompt; missing choices exit 2",
        "doctor --connect":
          "Read-only connectivity checks using configured Postgres endpoints",
      },
    });
  } else if (action === "status") {
    const execution = await readExecution(root);
    emit({
      database: "postgres",
      execution,
      observability: await readObservability(root),
      missing: resolveSetup(execution, {}).missing,
    });
  } else if (action === "doctor") {
    const environment = flags.get("--environment") ?? "local";
    if (!isEnvironment(environment)) {
      throw new Error("Choose --environment local|staging|prod");
    }
    if (environment === "local") {
      const report = await Effect.runPromise(
        Effect.gen(function* () {
          const doctor = yield* LocalDoctor;
          return yield* doctor.runDoctor(root);
        }).pipe(Effect.provide(LocalRuntimeLive)),
      );
      emit({ environment, ...report });
      if (!report.ok) process.exitCode = 1;
    } else {
      const report = await runDeployedDoctor(
        root,
        environment,
        { connect: flags.has("--connect") },
      );
      emit(report);
      if (!report.ok) process.exitCode = 1;
    }
  } else if (action === "configure") {
    const execution = await readExecution(root);
    const temporal = flags.get("--temporal");
    if (temporal && !["yes", "no"].includes(temporal)) {
      throw new Error("Choose --temporal yes|no");
    }
    const selection = resolveSetup(
      execution,
      temporal !== undefined ? { temporal: temporal === "yes" } : {},
    );
    const interactive =
      stdin.isTTY && !flags.has("--non-interactive") && !flags.has("--json");
    const prompt = interactive ? setupPrompts : undefined;
    prompt?.intro();
    if (prompt && selection.temporal === null) {
      selection.temporal = await prompt.temporal();
    }
    if (selection.temporal === null) {
      emit({
        ok: false,
        missing: ["temporal"],
        next: "pnpm run setup --temporal yes|no --observability console|local|gcp|off --non-interactive --json",
      });
      process.exitCode = 2;
    } else {
      const environment =
        flags.get("--environment") ??
        (prompt ? await prompt.environment() : "local");
      if (!isEnvironment(environment)) {
        throw new Error("Choose --environment local|staging|prod");
      }
      const previousObservability = (await readObservability(root))
        .environments[environment];
      const telemetryMode =
        flags.get("--observability") ??
        previousObservability?.mode ??
        (prompt ? await prompt.observability(environment) : undefined);
      const telemetryEndpoint =
        flags.get("--otel-endpoint") ??
        previousObservability?.endpoint ??
        (telemetryMode === "gcp" && prompt
          ? await prompt.field(
              "--otel-endpoint",
              "Collector HTTPS origin",
            )
          : undefined);
      const telemetryErrors = validateObservability(
        telemetryMode ?? "",
        environment,
        telemetryEndpoint,
      );
      if (telemetryErrors.length) {
        emit({
          ok: false,
          missing: telemetryErrors,
          next: "pnpm run setup help",
        });
        process.exitCode = 2;
      }
      let settings: NativeConfiguration | undefined;
      if (selection.temporal) {
        const previous = execution.environments[environment];
        const ask = async (flag: string, label: string, defaultValue = "") =>
          flags.get(flag) ??
          (prompt
            ? await prompt.field(flag, label, defaultValue)
            : defaultValue);
        const tls = await ask(
          "--tls",
          "Temporal TLS (yes / no)",
          previous?.tls === false ? "no" : "yes",
        );
        if (!["yes", "no"].includes(tls)) {
          throw new Error("Choose --tls yes|no");
        }
        const auth = await ask(
          "--auth",
          "Temporal authentication (none / api-key / mtls)",
          previous?.auth ?? "none",
        );
        if (!isNativeAuth(auth)) {
          throw new Error("Choose --auth none|api-key|mtls");
        }
        settings = {
          address: await ask(
            "--address",
            "Existing Temporal endpoint (host:port)",
            previous?.address,
          ),
          namespace: await ask(
            "--namespace",
            "Existing Temporal namespace",
            previous?.namespace,
          ),
          tls: tls === "yes",
          auth,
          dispatcherUrl: await ask(
            "--dispatcher-url",
            "Worker dispatcher URL",
            previous?.dispatcherUrl ??
              (environment === "local" ? "http://127.0.0.1:4311" : ""),
          ),
          apiUrl: await ask(
            "--api-url",
            "Application API URL",
            previous?.apiUrl ??
              (environment === "local"
                ? "http://127.0.0.1:4000"
                : `https://${environment === "staging" ? "staging." : ""}${project.domain}`),
          ),
          queuePrefix: await ask(
            "--queue-prefix",
            "Temporal queue prefix",
            previous?.queuePrefix ?? `${project.slug}-${environment}`,
          ),
          recoverySeconds: Number(
            flags.get("--recovery-seconds") ?? previous?.recoverySeconds ?? 60,
          ),
        };
        const errors = validateNative(settings, environment);
        if (errors.length) {
          emit({ ok: false, missing: errors, next: "pnpm run setup help" });
          process.exitCode = 2;
        }
      }
      if (!process.exitCode) {
        execution.temporal = selection.temporal;
        if (settings) execution.environments[environment] = settings;
        const templates = new Map<string, string>();
        if (settings) {
          const target = environment === "local" ? "dev" : environment;
          const fields = [
            "NATIVE_BRIDGE_SECRET",
            ...(settings.auth === "api-key"
              ? ["TEMPORAL_API_KEY"]
              : settings.auth === "mtls"
                ? ["TEMPORAL_CLIENT_CERT", "TEMPORAL_CLIENT_KEY"]
                : []),
            ...(environment !== "local"
              ? [
                  "POSTGRES_CONTROL_DB_URL",
                  "POSTGRES_SHARD_0_URL",
                  "POSTGRES_SHARD_1_URL",
                ]
              : []),
          ];
          const templateFields: [string, string[]][] = [
            [`.env.temporal.${target}`, fields],
            [`.env.${environment}`, ["NATIVE_BRIDGE_SECRET"]],
          ];
          for (const [file, references] of templateFields) {
            if (environment === "local" && file === ".env.local") continue;
            const path = join(root, file);
            const existing = await readFile(path, "utf8").catch((error) => {
              if (causeCode(error) === "ENOENT") return "";
              throw error;
            });
            templates.set(
              path,
              mergeSecretTemplate(
                existing,
                references.map((key) =>
                  secretTemplateReference(project.slug, target, key),
                ),
              ),
            );
          }
        }
        await syncExecution(root, execution);
        for (const [path, text] of templates) await writeFile(path, text);
        await command("pnpm", ["db:generate"], root, flags.has("--json"));
        if (!isTelemetryMode(telemetryMode)) {
          throw new Error("Choose --observability console|local|gcp|off");
        }
        const telemetry = await configureObservability(
          root,
          environment,
          telemetryMode,
          telemetryEndpoint,
        );
        if (prompt) {
          prompt.complete([
            ...setupChecklist(selection.temporal),
            ...telemetry.steps,
          ]);
        } else {
          emit({
            ok: true,
            database: "postgres",
            temporal: selection.temporal,
            environment,
            steps: [...setupChecklist(selection.temporal), ...telemetry.steps],
            next: "pnpm run setup doctor",
          });
        }
      }
    }
  } else {
    throw new Error("Usage: pnpm run setup configure|status|doctor|help");
  }
}

await main().catch((error) => {
  const message = redactDatabaseUrlsInText(
    error instanceof Error ? error.message : "Setup failed",
  );
  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify({
        ok: false,
        error: message,
        next: "pnpm run setup help",
      }),
    );
  } else {
    console.error(message);
  }
  process.exitCode = 1;
});
