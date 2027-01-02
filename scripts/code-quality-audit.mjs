#!/usr/bin/env node
// @ts-check
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const SCANNED_ROOTS = ["apps", "packages", "scripts"];
const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  ".wrangler",
  "state",
  "generated",
]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".mjs"]);
const TEST_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const MAX_COCHANGE_COMMIT_FILES = 30;
const CHURN_WINDOW_DAYS = 90;

/** @param {string} text */
function countCodeLines(text) {
  let inBlock = false;
  let count = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (inBlock) {
      if (trimmed.includes("*/")) inBlock = false;
      continue;
    }
    if (trimmed.length === 0 || trimmed.startsWith("//")) continue;
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlock = true;
      continue;
    }
    count += 1;
  }
  return count;
}

/** @param {string} root */
function collectSourceFiles(root) {
  /** @type {string[]} */
  const files = [];

  /** @param {string} dir */
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile() || entry.name.endsWith(".d.ts")) continue;
      if (!SOURCE_EXTENSIONS.has(extname(entry.name))) continue;
      const rel = relative(root, full).split(sep).join("/");
      if (TEST_PATTERN.test(rel)) continue;
      files.push(rel);
    }
  };

  for (const segment of SCANNED_ROOTS) {
    walk(join(root, segment));
  }
  return files.sort();
}

/** @param {ts.Node} node */
function isTsFunction(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

/** @param {ts.BinaryExpression} node */
function isLogicalOperator(node) {
  const kind = node.operatorToken.kind;
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken
  );
}

/** @param {ts.Node} node */
function isTsLoop(node) {
  return (
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  );
}

/**
 * Score a TypeScript `IfStatement` for cognitive complexity.
 * @param {ts.IfStatement} node
 * @param {ts.Node} parent
 * @param {number} nesting
 * @param {(child: ts.Node, parent: ts.Node, nesting: number) => number} walk
 */
function scoreTsIf(node, parent, nesting, walk) {
  const isElseIf = ts.isIfStatement(parent) && parent.elseStatement === node;
  let total = isElseIf ? 1 : 1 + nesting;
  total += walk(node.expression, node, nesting);
  total += walk(node.thenStatement, node, nesting + 1);
  if (!node.elseStatement) return total;
  if (ts.isIfStatement(node.elseStatement)) {
    return total + walk(node.elseStatement, node, nesting);
  }
  return total + 1 + walk(node.elseStatement, node, nesting + 1);
}

/**
 * Score a TypeScript AST node for SonarSource cognitive complexity.
 * @param {ts.Node} node
 * @param {ts.Node} parent
 * @param {number} nesting
 * @param {(child: ts.Node, parent: ts.Node, nesting: number) => number} walk
 */
function scoreTsNode(node, parent, nesting, walk) {
  if (ts.isIfStatement(node)) return scoreTsIf(node, parent, nesting, walk);
  if (isTsLoop(node)) {
    let total = 1 + nesting;
    ts.forEachChild(node, (child) => {
      const body = "statement" in node ? node.statement : undefined;
      total += walk(child, node, child === body ? nesting + 1 : nesting);
    });
    return total;
  }
  if (ts.isSwitchStatement(node)) {
    return (
      1 +
      nesting +
      walk(node.expression, node, nesting) +
      walk(node.caseBlock, node, nesting + 1)
    );
  }
  if (ts.isCatchClause(node)) {
    return 1 + nesting + walk(node.block, node, nesting + 1);
  }
  if (ts.isConditionalExpression(node)) {
    return (
      1 +
      nesting +
      walk(node.condition, node, nesting) +
      walk(node.whenTrue, node, nesting + 1) +
      walk(node.whenFalse, node, nesting + 1)
    );
  }
  if (ts.isBinaryExpression(node) && isLogicalOperator(node)) {
    const sameOp =
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === node.operatorToken.kind;
    return (
      (sameOp ? 0 : 1) +
      walk(node.left, node, nesting) +
      walk(node.right, node, nesting)
    );
  }
  if ((ts.isBreakStatement(node) || ts.isContinueStatement(node)) && node.label) {
    return 1;
  }
  let total = 0;
  ts.forEachChild(node, (child) => {
    total += walk(child, node, nesting);
  });
  return total;
}

/**
 * Compute SonarSource cognitive complexity for one TS function body.
 * @param {ts.FunctionLikeDeclarationBase} fnNode
 */
export function tsCognitiveComplexity(fnNode) {
  if (!fnNode.body) return 0;

  /**
   * @param {ts.Node} node
   * @param {ts.Node} parent
   * @param {number} nesting
   * @returns {number}
   */
  const walk = (node, parent, nesting) => {
    if (node !== fnNode && isTsFunction(node)) return 0;
    return scoreTsNode(node, parent, nesting, walk);
  };

  return walk(fnNode.body, fnNode, 0);
}

/**
 * Count mutable `let`/`var` bindings in a TS function's own scope.
 * @param {ts.FunctionLikeDeclarationBase} fnNode
 */
function tsMutableBindings(fnNode) {
  if (!fnNode.body) return 0;
  let count = 0;

  /** @param {ts.Node} node */
  const walk = (node) => {
    if (node !== fnNode && isTsFunction(node)) return;
    if (ts.isVariableDeclarationList(node)) {
      const isLetOrVar = (node.flags & ts.NodeFlags.Const) === 0;
      const isForInit =
        ts.isForStatement(node.parent) && node.parent.initializer === node;
      if (isLetOrVar && !isForInit) {
        count += node.declarations.length;
      }
    }
    ts.forEachChild(node, walk);
  };

  walk(fnNode.body);
  return count;
}

/**
 * Analyze a single file for code lines, imports, and per-function structural metrics.
 * @param {string} relPath
 * @param {string} content
 */
export function analyzeFileMetrics(relPath, content) {
  const source = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const codeLines = countCodeLines(content);
  const imports = source.statements.filter(ts.isImportDeclaration).length;
  const stats = {
    maxCognitive: 0,
    totalCognitive: 0,
    maxFnLines: 0,
    maxMutable: 0,
    functionCount: 0,
  };

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (isTsFunction(node)) {
      stats.functionCount += 1;
      const cog = tsCognitiveComplexity(node);
      stats.totalCognitive += cog;
      stats.maxCognitive = Math.max(stats.maxCognitive, cog);
      stats.maxFnLines = Math.max(
        stats.maxFnLines,
        countCodeLines(node.getText(source)),
      );
      stats.maxMutable = Math.max(stats.maxMutable, tsMutableBindings(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return {
    path: relPath,
    codeLines,
    imports,
    ...stats,
  };
}

/**
 * Parse `git log --since=... --name-only --pretty=format:---COMMIT---` into per-commit file arrays.
 * @param {string} rawLog
 */
export function parseGitCommitFiles(rawLog) {
  /** @type {string[][]} */
  const commits = [];
  for (const chunk of rawLog.split("---COMMIT---")) {
    const files = [
      ...new Set(
        chunk
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
      ),
    ];
    if (files.length > 0) commits.push(files);
  }
  return commits;
}

/**
 * Compute per-file commit churn and temporal co-change pairs from parsed commit lists.
 * @param {readonly (readonly string[])[]} commits
 * @param {ReadonlySet<string>} trackedFiles
 */
export function computeChurnAndCoChanges(commits, trackedFiles) {
  /** @type {Map<string, number>} */
  const churn = new Map();
  /** @type {Map<string, number>} */
  const pairCounts = new Map();

  for (const files of commits) {
    const relevant = files.filter((file) => trackedFiles.has(file)).sort();
    for (const file of relevant) {
      churn.set(file, (churn.get(file) ?? 0) + 1);
    }
    if (relevant.length < 2 || relevant.length > MAX_COCHANGE_COMMIT_FILES) {
      continue;
    }
    for (let i = 0; i < relevant.length; i++) {
      for (let j = i + 1; j < relevant.length; j++) {
        const key = `${relevant[i]}||${relevant[j]}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
  }

  const coChangePairs = [...pairCounts.entries()]
    .filter(([, count]) => count >= 2)
    .map(([key, count]) => {
      const [fileA = "", fileB = ""] = key.split("||");
      const union = (churn.get(fileA) ?? 0) + (churn.get(fileB) ?? 0) - count;
      const coupling = union > 0 ? Number((count / union).toFixed(2)) : 0;
      return { fileA, fileB, sharedCommits: count, coupling };
    })
    .sort((a, b) => b.sharedCommits - a.sharedCommits || b.coupling - a.coupling);

  return { churn, coChangePairs };
}

/**
 * Read 90-day git history safely (returns empty list when not in a git checkout).
 * @param {string} root
 */
function readGitCommits(root) {
  try {
    const stdout = execFileSync(
      "git",
      [
        "log",
        "--no-renames",
        `--since=${CHURN_WINDOW_DAYS} days ago`,
        "--name-only",
        "--pretty=format:---COMMIT---",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    );
    return parseGitCommitFiles(stdout);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`Skipping git churn analysis (${detail}).`);
    return [];
  }
}

/** @param {string} root */
export function runQualityAudit(root) {
  const files = collectSourceFiles(root);
  const trackedSet = new Set(files);
  const metrics = files.map((rel) =>
    analyzeFileMetrics(rel, readFileSync(join(root, rel), "utf8")),
  );

  /** @type {Map<string, number>} */
  const dirCounts = new Map();
  for (const file of files) {
    if (file.endsWith(".ts") || file.endsWith(".tsx")) {
      const dir = dirname(file);
      dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
    }
  }
  const largestDirs = [...dirCounts.entries()]
    .map(([directory, fileCount]) => ({ directory, fileCount }))
    .sort((a, b) => b.fileCount - a.fileCount)
    .slice(0, 10);

  const commits = readGitCommits(root);
  const { churn, coChangePairs } = computeChurnAndCoChanges(commits, trackedSet);

  const hotspots = metrics
    .map((item) => {
      const commits90d = churn.get(item.path) ?? 0;
      return {
        path: item.path,
        commits90d,
        maxCognitive: item.maxCognitive,
        totalCognitive: item.totalCognitive,
        codeLines: item.codeLines,
        hotspotScore: commits90d * item.maxCognitive,
      };
    })
    .filter((item) => item.hotspotScore > 0)
    .sort((a, b) => b.hotspotScore - a.hotspotScore)
    .slice(0, 15);

  const summary = {
    filesAnalyzed: metrics.length,
    commitsIn90dWindow: commits.length,
    maxFileCodeLines: Math.max(0, ...metrics.map((m) => m.codeLines)),
    maxFunctionLines: Math.max(0, ...metrics.map((m) => m.maxFnLines)),
    maxCognitiveComplexity: Math.max(0, ...metrics.map((m) => m.maxCognitive)),
    maxMutableBindings: Math.max(0, ...metrics.map((m) => m.maxMutable)),
    maxImportsPerFile: Math.max(0, ...metrics.map((m) => m.imports)),
    maxFilesPerDirectory: largestDirs[0]?.fileCount ?? 0,
    filesOver15Cognitive: metrics.filter((m) => m.maxCognitive > 15).length,
    filesOver4Mutable: metrics.filter((m) => m.maxMutable > 4).length,
    filesOver25Imports: metrics.filter((m) => m.imports > 25).length,
    dirsOver25Files: [...dirCounts.values()].filter((count) => count > 25).length,
  };

  return {
    summary,
    hotspots,
    coChangePairs: coChangePairs.slice(0, 15),
    largestDirs,
  };
}

/** @param {ReturnType<typeof runQualityAudit>} report */
function printHumanReport(report) {
  const { summary, hotspots, coChangePairs, largestDirs } = report;
  console.log("=== Code Quality Audit (read-only diagnostic) ===\n");
  console.log("Structural summary:");
  console.log(`  Files analyzed:            ${summary.filesAnalyzed}`);
  console.log(`  Commits (last 90d):        ${summary.commitsIn90dWindow}`);
  console.log(`  Max file code lines:       ${summary.maxFileCodeLines}`);
  console.log(`  Max function lines:        ${summary.maxFunctionLines}`);
  console.log(`  Max cognitive complexity:  ${summary.maxCognitiveComplexity}`);
  console.log(`  Max mutable let bindings:  ${summary.maxMutableBindings}`);
  console.log(`  Max imports per file:      ${summary.maxImportsPerFile}`);
  console.log(`  Max ts/tsx files per dir:  ${summary.maxFilesPerDirectory}`);
  console.log(
    `  Over-budget counts:        cognitive>15: ${summary.filesOver15Cognitive}, mutable>4: ${summary.filesOver4Mutable}, imports>25: ${summary.filesOver25Imports}, dirs>25: ${summary.dirsOver25Files}`,
  );

  console.log("\nTop 90-day churn x cognitive complexity hotspots:");
  if (hotspots.length === 0) {
    console.log("  (no hotspots with non-zero churn and complexity)");
  }
  for (const h of hotspots) {
    console.log(
      `  score=${String(h.hotspotScore).padStart(4)}  churn=${String(h.commits90d).padStart(3)}  cog=${String(h.maxCognitive).padStart(2)}  lines=${String(h.codeLines).padStart(3)}  ${h.path}`,
    );
  }

  console.log("\nTop 90-day temporal co-change pairs:");
  if (coChangePairs.length === 0) {
    console.log("  (no pairs with >= 2 shared commits)");
  }
  for (const pair of coChangePairs) {
    console.log(
      `  shared=${String(pair.sharedCommits).padStart(2)}  jaccard=${pair.coupling.toFixed(2)}  ${pair.fileA} <-> ${pair.fileB}`,
    );
  }

  console.log("\nLargest directories (non-test .ts/.tsx):");
  for (const entry of largestDirs.slice(0, 5)) {
    console.log(`  ${String(entry.fileCount).padStart(2)}  ${entry.directory}`);
  }
}

const isEntryPoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);

if (isEntryPoint) {
  const root = process.cwd();
  const report = runQualityAudit(root);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanReport(report);
  }
}
