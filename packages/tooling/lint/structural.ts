import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { collectModuleReferences } from "./internal-tables";

const SCANNED_ROOTS = ["apps", "packages"] as const;
const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  ".wrangler",
  "state",
  "generated",
]);
const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const FOLDER_COUNT_EXTENSIONS = new Set([".ts", ".tsx"]);
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export const MAX_FILES_PER_DIRECTORY = 25;

class TarjanSccFinder {
  private nextIndex = 0;
  private readonly indices = new Map<string, number>();
  private readonly lowlink = new Map<string, number>();
  private readonly onStack = new Set<string>();
  private readonly stack: string[] = [];
  private readonly components: string[][] = [];

  constructor(private readonly graph: ReadonlyMap<string, readonly string[]>) {}

  run(): string[][] {
    for (const node of [...this.graph.keys()].sort()) {
      if (!this.indices.has(node)) {
        this.strongConnect(node);
      }
    }
    return this.components;
  }

  private popComponent(root: string): string[] {
    const component: string[] = [];
    while (this.stack.length > 0) {
      const member = this.stack.pop();
      if (member === undefined) break;
      this.onStack.delete(member);
      component.push(member);
      if (member === root) break;
    }
    return component;
  }

  private strongConnect(node: string): void {
    const current = this.nextIndex;
    this.nextIndex += 1;
    this.indices.set(node, current);
    this.lowlink.set(node, current);
    this.stack.push(node);
    this.onStack.add(node);

    const neighbors = this.graph.get(node) ?? [];
    for (const neighbor of neighbors) {
      if (!this.indices.has(neighbor)) {
        this.strongConnect(neighbor);
        const nodeLow = this.lowlink.get(node) ?? current;
        const neighborLow = this.lowlink.get(neighbor) ?? current;
        this.lowlink.set(node, Math.min(nodeLow, neighborLow));
      } else if (this.onStack.has(neighbor)) {
        const nodeLow = this.lowlink.get(node) ?? current;
        const neighborIndex = this.indices.get(neighbor) ?? current;
        this.lowlink.set(node, Math.min(nodeLow, neighborIndex));
      }
    }

    if (this.lowlink.get(node) !== current) return;
    const component = this.popComponent(node);
    const hasSelfLoop = component.length === 1 && neighbors.includes(node);
    if (component.length > 1 || hasSelfLoop) {
      this.components.push([...component].sort());
    }
  }
}

/**
 * Find all circular dependency strongly connected components using Tarjan's SCC algorithm.
 */
export function findCircularDependencies(
  graph: ReadonlyMap<string, readonly string[]>,
): string[][] {
  return new TarjanSccFinder(graph).run();
}

/**
 * Resolve a relative import specifier against known repository-relative POSIX file paths.
 */
export function resolveRelativeModule(
  fromPosixPath: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = relative("/", resolve("/", dirname(fromPosixPath), specifier))
    .split(sep)
    .join("/");

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.mts`,
    `${base}/index.cts`,
  ];

  if (base.endsWith(".js")) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`);
  } else if (base.endsWith(".mjs")) {
    candidates.push(`${base.slice(0, -4)}.mts`, `${base.slice(0, -4)}.ts`);
  } else if (base.endsWith(".cjs")) {
    candidates.push(`${base.slice(0, -4)}.cts`, `${base.slice(0, -4)}.ts`);
  }

  return candidates.find((candidate) => knownFiles.has(candidate));
}

/**
 * Check a set of source files for circular relative imports using Tarjan's SCC algorithm.
 */
export function checkRelativeImportCycles(
  files: readonly { readonly path: string; readonly content: string }[],
): string[] {
  const knownFiles = new Set(files.map((file) => file.path));
  const graph = new Map<string, readonly string[]>();

  for (const file of files) {
    const targets = new Set<string>();
    for (const ref of collectModuleReferences(file.path, file.content)) {
      const target = resolveRelativeModule(file.path, ref.specifier, knownFiles);
      if (target !== undefined) targets.add(target);
    }
    graph.set(file.path, [...targets].sort());
  }

  return findCircularDependencies(graph).map(
    (scc) =>
      `Circular relative import cycle (${scc.length} files): ${[...scc, scc[0]].join(" -> ")}`,
  );
}

/**
 * Enforce flat-folder sprawl limit (<= maxFiles non-test .ts/.tsx files per directory).
 */
export function checkFolderSprawl(
  filePaths: readonly string[],
  maxFiles = MAX_FILES_PER_DIRECTORY,
): string[] {
  const counts = new Map<string, number>();
  for (const filePath of filePaths) {
    if (TEST_FILE_PATTERN.test(filePath) || filePath.endsWith(".d.ts")) continue;
    if (!FOLDER_COUNT_EXTENSIONS.has(extname(filePath))) continue;
    const directory = dirname(filePath);
    counts.set(directory, (counts.get(directory) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, count]) => count > maxFiles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([directory, count]) =>
        `Directory "${directory}" has ${count} non-test .ts/.tsx files (maximum ${maxFiles}). Group cohesive modules into subdirectories to avoid flat-folder sprawl.`,
    );
}

async function collectWorkspaceTsFiles(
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
      collected.push(...(await collectWorkspaceTsFiles(root, full)));
      continue;
    }
    if (!entry.isFile() || entry.name.endsWith(".d.ts")) continue;
    if (!TS_EXTENSIONS.has(extname(entry.name))) continue;
    const rel = relative(root, full).split(sep).join("/");
    if (TEST_FILE_PATTERN.test(rel)) continue;
    collected.push(rel);
  }
  return collected;
}

/**
 * Scan `apps/` and `packages/` for circular relative imports and flat-folder sprawl.
 */
export async function scanStructuralHealth(root: string): Promise<string[]> {
  const nested = await Promise.all(
    SCANNED_ROOTS.map((segment) =>
      collectWorkspaceTsFiles(root, join(root, segment)),
    ),
  );
  const paths = nested.flat();

  const loaded = await Promise.all(
    paths.map(async (rel) => ({
      path: rel,
      content: await readFile(join(root, rel), "utf8"),
    })),
  );

  return [
    ...checkRelativeImportCycles(loaded),
    ...checkFolderSprawl(paths),
  ];
}
