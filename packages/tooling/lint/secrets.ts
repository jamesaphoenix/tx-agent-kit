import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

const SCANNED_ROOTS = ["apps", "packages", "scripts"] as const;

const SCANNED_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".toml",
  ".sh",
]);

const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  ".wrangler",
  "migrations",
  "generated",
  "bones",
  "state",
]);

const ACCOUNT_ID_CONTEXT =
  /\b(?:account_id|accountId|CLOUDFLARE_ACCOUNT_ID)\b/i;

const HEX_32_LITERAL = /(["'`])([0-9a-fA-F]{32})\1/g;

const LIVE_SECRET_PATTERNS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  { label: "Stripe live secret key", pattern: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/ },
  { label: "AWS access key ID", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    label: "1Password service account token",
    pattern: /\bops_eyJ[A-Za-z0-9_-]{20,}\b/,
  },
  {
    label: "GitHub personal access token",
    pattern: /\bghp_[A-Za-z0-9]{36}\b/,
  },
];

function isPlaceholderHex32(hex: string): boolean {
  const lower = hex.toLowerCase();
  if (/^0{24,}[0-9a-f]*$/.test(lower)) return true;
  if (/^(.)\1{31}$/.test(lower)) return true;
  if (lower === "0123456789abcdef0123456789abcdef") return true;
  return false;
}

function isWranglerConfig(path: string): boolean {
  return /(?:^|\/)wrangler[^/]*\.(?:jsonc?|toml)$/.test(path);
}

function findLineSecretFailures(
  path: string,
  line: string,
  lineNumber: number,
): string[] {
  const failures: string[] = [];
  for (const { label, pattern } of LIVE_SECRET_PATTERNS) {
    if (pattern.test(line)) {
      failures.push(
        `${path}:${lineNumber}: hardcoded ${label} is forbidden (use op:// references or environment variables)`,
      );
    }
  }
  return failures;
}

function findLineAccountIdFailures(
  path: string,
  lines: readonly string[],
  index: number,
  isScriptsOrWrangler: boolean,
): string[] {
  const line = lines[index] ?? "";
  const failures: string[] = [];
  HEX_32_LITERAL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HEX_32_LITERAL.exec(line)) !== null) {
    const literal = match[2];
    if (!literal || isPlaceholderHex32(literal)) continue;
    const nearby = lines
      .slice(Math.max(0, index - 5), Math.min(lines.length, index + 2))
      .join("\n");
    if (isScriptsOrWrangler || ACCOUNT_ID_CONTEXT.test(nearby)) {
      failures.push(
        `${path}:${index + 1}: hardcoded Cloudflare account_id literal "${literal}" is forbidden (read CLOUDFLARE_ACCOUNT_ID from env or environment config)`,
      );
    }
  }
  return failures;
}

/**
 * Inspect a single source/config file for hardcoded Cloudflare 32-char hex
 * `account_id` literals or live provider secret tokens.
 */
export function checkFileForHardcodedSecrets(
  path: string,
  content: string,
): string[] {
  const failures: string[] = [];
  const lines = content.split("\n");
  const isScriptsOrWrangler =
    path.startsWith("scripts/") || isWranglerConfig(path);

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    failures.push(...findLineSecretFailures(path, line, index + 1));
    failures.push(
      ...findLineAccountIdFailures(path, lines, index, isScriptsOrWrangler),
    );
  }

  return failures;
}

async function collectFiles(
  root: string,
  currentDir: string,
  output: string[],
): Promise<void> {
  if (!existsSync(currentDir)) return;
  const entries = await readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(root, full, output);
      continue;
    }
    if (!entry.isFile()) continue;
    const rel = relative(root, full).split(sep).join("/");
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel)) continue;
    if (!SCANNED_EXTENSIONS.has(extname(entry.name))) continue;
    output.push(rel);
  }
}

/**
 * Scan repository source and scripts for hardcoded Cloudflare account IDs
 * and live secrets, excluding tests, migrations, and generated artifacts.
 */
export async function scanHardcodedSecrets(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const dir of SCANNED_ROOTS) {
    await collectFiles(root, join(root, dir), files);
  }
  const results = await Promise.all(
    files.map(async (rel) =>
      checkFileForHardcodedSecrets(rel, await readFile(join(root, rel), "utf8")),
    ),
  );
  return results.flat();
}
