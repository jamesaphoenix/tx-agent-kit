import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

const SCANNED_DIRS = ["apps", "packages", "scripts", "docs"] as const;
const SCANNED_ROOT_FILES = ["AGENTS.md", "README.md"] as const;
const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  ".wrangler",
  "state",
  "generated",
]);
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".md",
  ".mdx",
  ".txt",
  ".json",
  ".yml",
  ".yaml",
  ".sql",
  ".css",
  ".html",
]);
const EM_DASH = "\u2014";

/**
 * Reject em dash characters (`\u2014`) in source and documentation files.
 */
export function checkNoEmDash(path: string, content: string): string[] {
  if (!content.includes(EM_DASH)) return [];
  const failures: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? "").includes(EM_DASH)) {
      failures.push(
        `${path}:${i + 1}: em dash (\\u2014) is forbidden; use a hyphen, comma, colon, or parentheses instead.`,
      );
    }
  }
  return failures;
}

async function collectTextFiles(directory: string): Promise<string[]> {
  if (!existsSync(directory)) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const collected: string[] = [];
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await collectTextFiles(full)));
      continue;
    }
    if (entry.isFile() && TEXT_EXTENSIONS.has(extname(entry.name))) {
      collected.push(full);
    }
  }
  return collected;
}

/**
 * Scan source and docs across the repository for forbidden em dashes.
 */
export async function scanNoEmDash(root: string): Promise<string[]> {
  const dirFiles = await Promise.all(
    SCANNED_DIRS.map((dir) => collectTextFiles(join(root, dir))),
  );
  const rootFiles = SCANNED_ROOT_FILES.map((file) => join(root, file)).filter(
    (abs) => existsSync(abs),
  );
  const allFiles = [...dirFiles.flat(), ...rootFiles];

  const failures = await Promise.all(
    allFiles.map(async (abs) =>
      checkNoEmDash(
        relative(root, abs).split(sep).join("/"),
        await readFile(abs, "utf8"),
      ),
    ),
  );

  return failures.flat();
}
