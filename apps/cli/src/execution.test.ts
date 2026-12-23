import { operationsById } from "@tx-agent-kit/application";
import {
  LocalDatabase,
  LocalInfra,
  LocalRuntimeError,
  LocalSeed,
  ProcessSupervisor,
  WorktreeState,
} from "@tx-agent-kit/local-runtime";
import { Effect, FileSystem, Layer, Path } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vitest";
import { formatErrorDetails } from "./errors";
import { CliExecution } from "./execution";

/** Local commands stop at their first step, so these tests start nothing on this machine. */
const localRuntime = Layer.mergeAll(
  Layer.mock(WorktreeState, {
    repositoryRoot: () =>
      Effect.fail(new LocalRuntimeError({ code: "STARTED", message: "Stopped by the test." })),
  }),
  Layer.mock(LocalInfra, {}),
  Layer.mock(LocalDatabase, {}),
  Layer.mock(LocalSeed, {}),
  Layer.mock(ProcessSupervisor, {}),
);
/** The only file is a saved login, kept in memory, so no test can reach your real logins. */
const files = FileSystem.layerNoop({
  readFileString: () =>
    Effect.succeed(JSON.stringify({ url: "https://staging.example.test", token: "test" })),
});
const services = CliExecution.Live.pipe(
  Layer.provideMerge(Layer.mergeAll(localRuntime, files, Path.layer, FetchHttpClient.layer)),
);

/** Whether the CLI goes ahead with an operation, up to checking its input, or first asks for --yes. */
const run = (
  id: keyof typeof operationsById,
  options: { readonly yes: boolean; readonly profile?: string },
) =>
  Effect.runPromise(
    CliExecution.use((cli) =>
      cli.executeOperation(
        operationsById[id],
        { tenantId: "org_1", workspaceId: "workspace_1", id: "item_1" },
        { persona: "owner", dryRun: true, ...options },
      ),
    ).pipe(
      Effect.match({
        onSuccess: () => "runs",
        onFailure: (error) => {
          const { code } = formatErrorDetails(error);
          return { STARTED: "runs", invalid: "runs", CONFIRMATION_REQUIRED: "asks" }[code] ?? code;
        },
      }),
      Effect.provide(services),
    ),
  );

describe("asking for --yes", () => {
  it.each([
    // Cannot be undone.
    { id: "deleteOrganization", local: "asks", remote: "asks" },
    { id: "transferOwnership", local: "asks", remote: "asks" },
    // Costs money, except on this machine, where credits and payments are only test data.
    { id: "checkout", local: "runs", remote: "asks" },
    { id: "topup", local: "runs", remote: "asks" },
    { id: "portal", local: "runs", remote: "asks" },
    { id: "requestNativeJob", local: "runs", remote: "asks" },
    { id: "commitCredits", local: "runs", remote: "asks" },
    // Neither.
    { id: "createWorkspace", local: "runs", remote: "runs" },
    { id: "getCreditAccount", local: "runs", remote: "runs" },
  ] as const)("$id: $local locally, $remote on a remote profile", async ({ id, local, remote }) => {
    expect(await run(id, { yes: false })).toBe(local);
    expect(await run(id, { yes: false, profile: "staging" })).toBe(remote);
    expect(await run(id, { yes: true })).toBe("runs");
    expect(await run(id, { yes: true, profile: "staging" })).toBe("runs");
  });
});

it.each([
  { problem: "a missing name", input: { tenantId: "org_1" } },
  { problem: "a name that is empty", input: { tenantId: "org_1", name: "" } },
  { problem: "an unknown field", input: { tenantId: "org_1", name: "Design", nmae: "Design" } },
  { problem: "an id that leaves its place in the URL", input: { tenantId: "..", name: "Design" } },
])("refuses $problem in a remote dry run, exactly like the real call", async ({ input }) => {
  const refusal = (dryRun: boolean) =>
    Effect.runPromise(
      CliExecution.use((cli) =>
        cli.executeOperation(operationsById.createWorkspace, input, {
          persona: "owner",
          profile: "staging",
          yes: false,
          dryRun,
        }),
      ).pipe(Effect.flip, Effect.provide(services)),
    );
  const real = await refusal(false);
  expect(real).toMatchObject({ code: "invalid" });
  expect(await refusal(true)).toEqual(real);
});
