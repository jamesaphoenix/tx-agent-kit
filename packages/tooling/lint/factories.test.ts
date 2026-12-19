import { expect, it } from "vitest";
import { checkFactoryCoverage, factoryNames } from "./factories";

it("requires every owned table exactly once and rejects orphan registrations", () => {
  const tables = [{ name: "notes", owner: "notes" }];
  expect(
    checkFactoryCoverage(tables, [{ owner: "notes", names: ["notes"] }]),
  ).toEqual([]);
  expect(checkFactoryCoverage(tables, [])).toContain(
    "Missing test factory: notes.notes",
  );
  expect(
    checkFactoryCoverage(tables, [{ owner: "other", names: ["notes"] }]),
  ).toContain("Orphan test factory: other.notes");
  expect(
    checkFactoryCoverage(tables, [
      { owner: "notes", names: ["notes", "notes"] },
    ]),
  ).toContain("Duplicate test factory: notes.notes");
});

it("reads the exported registry structurally, without accepting comments or strings", () => {
  expect(
    factoryNames(
      "// export const testFactories={fake:f};\nexport const testFactories = { notes: createNote, 'more_notes': createMore }; ",
    ),
  ).toEqual(["notes", "more_notes"]);
  expect(factoryNames("const testFactories = {notes:f};")).toEqual([]);
});

it("handles as const, satisfies, shorthand properties, makeTableFactory calls, spreads and re-exports", () => {
  expect(
    factoryNames(`
      import { makeTableFactory } from "@tx-agent-kit/testing";
      const features = makeTableFactory(featuresTable, { required: ["tenantId"] });
      export const testFactories = {
        features,
        feature_votes: makeTableFactory(votesTable, { required: ["tenantId", "featureId"] }),
        ["feature_tags"]: createTagFactory,
      } as const;
    `),
  ).toEqual(["features", "feature_votes", "feature_tags"]);

  expect(
    factoryNames(`
      const base = { notes: makeTableFactory(notesTable) };
      const local = ({ ...base, comments: makeTableFactory(commentsTable) }) satisfies Record<string, Function>;
      export { local as testFactories };
    `),
  ).toEqual(["notes", "comments"]);

  expect(
    factoryNames(
      `export const testFactories = Object.freeze({ items: createItem });`,
    ),
  ).toEqual(["items"]);

  const modules: Record<string, string> = {
    "./factory-impl": `export const testFactories = { notes: makeTableFactory(notesTable) } as const;`,
    "./aliased-impl": `export const domainFactories = { audit_log: makeTableFactory(auditLog) } as const;`,
  };
  expect(
    factoryNames(`export { testFactories } from "./factory-impl";`, (spec) =>
      modules[spec],
    ),
  ).toEqual(["notes"]);
  expect(
    factoryNames(
      `export { domainFactories as testFactories } from "./aliased-impl";`,
      (spec) => modules[spec],
    ),
  ).toEqual(["audit_log"]);
  expect(
    factoryNames(`export * from "./factory-impl";`, (spec) => modules[spec]),
  ).toEqual(["notes"]);
});
