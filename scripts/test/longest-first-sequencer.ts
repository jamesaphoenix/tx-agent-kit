import { Schema } from "effect";
import { existsSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

export interface TimingOverrides {
  readonly durationsMs?: Readonly<Record<string, number>>;
  readonly rootDir?: string;
}

function heuristicWeight(moduleId: string): number {
  let bonus = 0;
  if (/\.integration\.(?:test|spec)\./u.test(moduleId)) bonus += 100_000;
  else if (/\.hermetic\.(?:test|spec)\./u.test(moduleId)) bonus += 80_000;
  else if (/\.native\.(?:test|spec)\./u.test(moduleId)) bonus += 60_000;
  else if (/\.play\.(?:test|spec)\./u.test(moduleId)) bonus += 40_000;
  else if (/\.build\.(?:test|spec)\./u.test(moduleId)) bonus += 30_000;

  try {
    return bonus + statSync(moduleId).size;
  } catch {
    return bonus;
  }
}

function loadTimingsFile(
  filePath: string | undefined,
): Record<string, number> {
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const parsed = Schema.decodeSync(
      Schema.fromJsonString(Schema.JsonObject),
    )(readFileSync(filePath, "utf8"));
    const cleaned: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        cleaned[key] = value;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

export function sortLongestFirst<T extends { readonly moduleId: string }>(
  files: readonly T[],
  options: TimingOverrides = {},
): T[] {
  const durations = options.durationsMs ?? {};
  const rootDir = options.rootDir ?? process.cwd();

  const scoreOf = (moduleId: string): number => {
    const rel = relative(rootDir, moduleId).replace(/\\/gu, "/");
    if (typeof durations[moduleId] === "number") return durations[moduleId];
    if (typeof durations[rel] === "number") return durations[rel];
    return heuristicWeight(moduleId);
  };

  return [...files].sort((left, right) => {
    const delta = scoreOf(right.moduleId) - scoreOf(left.moduleId);
    if (delta !== 0) return delta;
    return left.moduleId.localeCompare(right.moduleId);
  });
}

/**
 * Vitest sequencer that schedules slowest test files first to minimize
 * multi-worker tail latency while keeping deterministic tie-breaking.
 */
export class LongestFirstSequencer extends BaseSequencer {
  override async sort(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const durationsMs = loadTimingsFile(process.env.VITEST_TIMINGS_FILE);
    return sortLongestFirst(files, {
      durationsMs,
      rootDir: this.ctx.config.root,
    });
  }
}
