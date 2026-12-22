import { LOCAL_PERSONAS } from "@tx-agent-kit/local-runtime";
import { Command, Flag } from "effect/cli";
import { cliCatalog, operationSummary } from "./catalog";
import { emitCommandOutput } from "./output";

export const rootBaseCommand = Command.make("tx-kit").pipe(
  Command.withDescription(
    "Node.js + Postgres Effect 4 SaaS CLI (local worktree-isolated by default, explicit remote profiles)",
  ),
  Command.withSharedFlags({
    json: Flag.Boolean("json").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Emit structured JSON output"),
    ),
    human: Flag.Boolean("human").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Emit human-readable output"),
    ),
    org: Flag.String("org").pipe(
      Flag.optional,
      Flag.withDescription("Organization / tenant ID override"),
    ),
    workspace: Flag.String("workspace").pipe(
      Flag.optional,
      Flag.withDescription("Workspace ID override"),
    ),
    profile: Flag.String("profile").pipe(
      Flag.optional,
      Flag.withDescription("Remote CLI profile name"),
    ),
    persona: Flag.Literals("persona", LOCAL_PERSONAS).pipe(
      Flag.withDefault("owner"),
      Flag.withDescription("Who to be in this worktree"),
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Confirm destructive or billable operations"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Validate and preview request without executing"),
    ),
  }),
  Command.withHandler((shared) =>
    emitCommandOutput(
      "",
      {
        usage:
          "pnpm cli <group> <command> [--input JSON|@file|-] [--org ID] [--workspace ID] [--profile NAME]",
        default: "Direct local application execution, isolated per Git worktree.",
        commands: cliCatalog().map(operationSummary),
        utilities: [
          "ops list [--static] [--json]",
          "ops schema <operation>",
          "ops call <operation> [--input JSON|@file|-]",
          "api list",
          "api schema <operation>",
          "api call <operation>",
          "dev status [--json|--human]",
          "dev seed [--all]",
          "dev doctor [--json|--human]",
          "dev reset --yes",
          "context set --org ID --workspace ID",
          "context show",
          "auth login --profile NAME --url URL [--token-env VAR]",
          "auth logout --profile NAME",
          "jobs drain",
          "setup [--environment local|staging|prod] [--temporal yes|no] [--observability console|local|gcp|off]",
          "setup status",
          "setup doctor --environment ENV [--connect]",
        ],
      },
      shared,
    ),
  ),
);
