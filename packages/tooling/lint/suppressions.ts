import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const SCANNED_ROOTS = ["apps", "packages", "scripts"] as const;
const IGNORED_DIRS = new Set(["node_modules", "dist", ".wrangler", "state"]);
const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const NESTED_CONFIG = /(?:^|\/)(?:\.?oxlintrc\.jsonc?|oxlint\.config\.[cm]?[jt]s|\.eslint(?:rc[^/]*|ignore)|\.oxlintignore)$/;

// A directive counts at the start of a comment, or of a line inside a block comment.
const DIRECTIVE =
  /(?:^|\/\/|\*)[ \t/*]*(@ts-(?:ignore|nocheck|expect-error)|(?:oxlint|eslint)-(?:disable|enable)[\w-]*|Stryker disable)(.*)$/gm;

/** Whether a test may switch this one check off for the next line. */
const isReviewedTestDirective = (directive: string, rest: string): boolean => {
  const text = rest.trim();
  if (directive === "@ts-expect-error") return /[a-z]{3,}.* /i.test(text);
  return (
    directive === "oxlint-disable-next-line" &&
    /^agent-kit\/domain-schema -- \S/.test(text)
  );
};

/**
 * Find comments that switch the compiler, the linter or mutation testing off. This runs outside
 * Oxlint on purpose: a disable comment would silence an Oxlint rule that looked for one. Tests may
 * use `@ts-expect-error` with a reason, which fails once the error is gone, to prove a type is
 * rejected.
 */
export function checkSuppressions(path: string, content: string): string[] {
  if (NESTED_CONFIG.test(path))
    return [
      `${path}: a nested lint configuration can switch rules off; configure Oxlint in the root .oxlintrc.json`,
    ];
  if (!CODE.test(path)) return [];
  const testFile = TEST.test(path);
  return Array.from(content.matchAll(DIRECTIVE)).flatMap((match) => {
    const directive = match[1] ?? "";
    if (testFile && isReviewedTestDirective(directive, match[2] ?? "")) return [];
    const line = content
      .slice(0, match.index + match[0].indexOf(directive))
      .split("\n").length;
    const remedy = directive === "Stryker disable" ? "add the missing test" : "fix the error";
    return [
      `${path}:${line}: ${directive} is forbidden; ${remedy} instead${testFile ? " (a test may use @ts-expect-error with a reason)" : ""}`,
    ];
  });
}

async function collectFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = join(directory, entry.name);
      if (entry.isDirectory())
        return IGNORED_DIRS.has(entry.name) ? [] : collectFiles(full);
      return entry.isFile() && (CODE.test(entry.name) || NESTED_CONFIG.test(entry.name))
        ? [full]
        : [];
    }),
  );
  return nested.flat();
}

/** Check every source file, test and nested lint configuration under the workspace roots. */
export async function scanSuppressions(root: string): Promise<string[]> {
  const files = await Promise.all(
    SCANNED_ROOTS.map((directory) => collectFiles(join(root, directory))),
  );
  const failures = await Promise.all(
    files.flat().map(async (file) =>
      checkSuppressions(
        relative(root, file).split(sep).join("/"),
        await readFile(file, "utf8"),
      ),
    ),
  );
  return failures.flat();
}
