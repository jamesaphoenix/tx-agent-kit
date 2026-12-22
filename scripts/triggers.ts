import { readFile } from "node:fs/promises";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";

/** Marks the last part of a migration: the trigger SQL of every domain. */
const heading = "-- Triggers of every domain\n";

/**
 * The trigger SQL of every listed domain, from `src/triggers.postgres.sql`. Drizzle cannot describe
 * triggers, so each migration ends with all of it.
 */
export const readTriggers = async (domains: ReadonlyArray<string>) => {
  const files = await Promise.all(
    domains.map((domain) =>
      readFile(
        `packages/domains/${domain}/src/triggers.postgres.sql`,
        "utf8",
      ).catch((error) => {
        if (causeCode(error) === "ENOENT") return "";
        throw error;
      }),
    ),
  );
  return files.filter(Boolean).join("\n");
};

/** The trigger SQL that a migration ends with. */
export const triggersOf = (migration: string) =>
  migration.split(heading).at(1) ?? "";

const dropTriggers = (triggers: string) =>
  Array.from(
    triggers.matchAll(
      /^CREATE (?:OR REPLACE |CONSTRAINT )?TRIGGER (\w+)\s[^;]*?\sON (\w+)/gm,
    ),
    ([, name, table]) => `DROP TRIGGER IF EXISTS ${name} ON ${table};\n`,
  ).join("");

/**
 * Replaces the triggers of the previous migration around a generated one. A trigger that was deleted
 * from its domain must not live on in deployed databases.
 */
export const replaceTriggers = (
  migration: string,
  installed: string,
  current: string,
) =>
  `${dropTriggers(installed)}${migration}${current && `\n${heading}${current}`}`;
