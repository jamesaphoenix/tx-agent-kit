import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  LocalRuntimeLive,
  ProjectChoices,
  type Choices,
  type ProjectChoicesService,
} from "./index";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "choices-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const run = <A, E>(use: (choices: ProjectChoicesService) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    ProjectChoices.use(use).pipe(Effect.provide(LocalRuntimeLive)),
  );
const instructions = () => readFile(join(root, "AGENTS.md"), "utf8");
const decided: Choices = {
  temporal: true,
  telemetry: { local: { mode: "console" }, staging: { mode: "gcp" } },
};

it("starts undecided, and reads back what was saved", async () => {
  expect(await run((choices) => choices.read(root))).toEqual({
    temporal: null,
    telemetry: {},
  });
  await run((choices) => choices.save(root, decided));
  expect(await run((choices) => choices.read(root))).toEqual(decided);
});

it("tells agents what was decided, and leaves the rest of AGENTS.md alone", async () => {
  await writeFile(join(root, "AGENTS.md"), "# Project\n");
  await run((choices) => choices.save(root, decided));
  await writeFile(
    join(root, "AGENTS.md"),
    `${await instructions()}\n## Rules\n\nKeep $1 and $& as they are.\n`,
  );
  await run((choices) => choices.save(root, { ...decided, temporal: false }));
  const text = await instructions();
  expect(text).toMatch(/^# Project\n/);
  expect(text).toMatch(/\n## Rules\n\nKeep \$1 and \$& as they are\.\n$/);
  expect(text).toContain("Temporal decision: disabled.");
  expect(text).not.toContain("Temporal decision: enabled.");
  expect(text).toContain("local: console, staging: gcp, prod: undecided.");
  expect(text.match(/decision:start/g)).toHaveLength(2);
});

it("reads the files of an older setup, and refuses one it cannot read", async () => {
  await writeFile(
    join(root, "execution.config.json"),
    JSON.stringify({
      version: 1,
      temporal: true,
      environments: { local: { address: "127.0.0.1:7233" } },
    }),
  );
  await writeFile(
    join(root, "observability.config.json"),
    JSON.stringify({
      version: 1,
      environments: { prod: { mode: "gcp", endpoint: "https://telemetry.example.test" } },
    }),
  );
  expect(await run((choices) => choices.read(root))).toEqual({
    temporal: true,
    telemetry: { prod: { mode: "gcp" } },
  });
  await writeFile(join(root, "execution.config.json"), '{"version":1}');
  await expect(run((choices) => choices.read(root))).rejects.toThrow(
    "execution.config.json",
  );
});
