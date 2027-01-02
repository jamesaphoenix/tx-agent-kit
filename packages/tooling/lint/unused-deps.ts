import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { Schema } from "effect";
import { collectModuleReferences } from "./internal-tables";

const IGNORED_DIRS = new Set(["node_modules", "dist", ".wrangler", "state", "generated"]);
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const TEST_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CSS_IMPORT_PATTERN = /@import\s+["']([^"']+)["']/g;

const decodePackageManifest = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);

/**
 * Extract the npm package name (including `@scope/name`) from an import specifier.
 */
export function barePackageName(specifier: string): string | undefined {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("@/") ||
    specifier.startsWith("node:") ||
    specifier.startsWith("http://") ||
    specifier.startsWith("https://")
  ) {
    return undefined;
  }
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined;
  }
  return parts[0] || undefined;
}

/**
 * Collect package names imported by a code or CSS file.
 */
export function collectReferencedPackages(
  path: string,
  content: string,
): Set<string> {
  const packages = new Set<string>();
  const ext = extname(path);

  if (ext === ".css") {
    for (const match of content.matchAll(CSS_IMPORT_PATTERN)) {
      const pkg = match[1] ? barePackageName(match[1]) : undefined;
      if (pkg) packages.add(pkg);
    }
    return packages;
  }

  if (CODE_EXTENSIONS.has(ext)) {
    for (const ref of collectModuleReferences(path, content)) {
      const pkg = barePackageName(ref.specifier);
      if (pkg) packages.add(pkg);
    }
  }

  return packages;
}

/**
 * Pure check verifying every runtime dependency in a workspace manifest is referenced
 * by at least one non-test source or CSS file in that package.
 */
export function checkManifestUnusedDeps(input: {
  readonly manifestPath: string;
  readonly dependencies: readonly string[];
  readonly files: readonly { readonly path: string; readonly content: string }[];
}): string[] {
  const used = new Set<string>();
  for (const file of input.files) {
    for (const pkg of collectReferencedPackages(file.path, file.content)) {
      used.add(pkg);
    }
  }

  return [...input.dependencies]
    .filter((dep) => !used.has(dep))
    .sort()
    .map(
      (dep) =>
        `${input.manifestPath}: unused runtime dependency "${dep}". Remove it or move CLI/dev tools to devDependencies.`,
    );
}

async function collectPackageFiles(
  root: string,
  directory: string,
): Promise<string[]> {
  if (!existsSync(directory)) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const collected: string[] = [];
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await collectPackageFiles(root, full)));
      continue;
    }
    if (!entry.isFile() || entry.name.endsWith(".d.ts")) continue;
    const ext = extname(entry.name);
    if (!CODE_EXTENSIONS.has(ext) && ext !== ".css") continue;
    const rel = relative(root, full).split(sep).join("/");
    if (TEST_PATTERN.test(rel)) continue;
    collected.push(rel);
  }
  return collected;
}

async function discoverWorkspaceManifests(
  root: string,
  directory: string,
): Promise<string[]> {
  if (!existsSync(directory)) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await discoverWorkspaceManifests(root, full)));
    } else if (entry.isFile() && entry.name === "package.json") {
      found.push(relative(root, full).split(sep).join("/"));
    }
  }
  return found;
}

/**
 * Scan all workspace packages under `apps/` and `packages/` for unused runtime dependencies.
 */
export async function scanUnusedDependencies(root: string): Promise<string[]> {
  const nested = await Promise.all(
    ["apps", "packages"].map((dir) =>
      discoverWorkspaceManifests(root, join(root, dir)),
    ),
  );
  const manifestPaths = nested.flat().sort();

  const checks = await Promise.all(
    manifestPaths.map(async (manifestPath) => {
      const manifest = decodePackageManifest(
        await readFile(join(root, manifestPath), "utf8"),
      );
      const dependencies = Object.keys(manifest.dependencies ?? {});
      if (dependencies.length === 0) return [];
      const packageDir = join(root, manifestPath, "..");
      const filePaths = await collectPackageFiles(root, packageDir);
      const files = await Promise.all(
        filePaths.map(async (rel) => ({
          path: rel,
          content: await readFile(join(root, rel), "utf8"),
        })),
      );
      return checkManifestUnusedDeps({ manifestPath, dependencies, files });
    }),
  );

  return checks.flat();
}
