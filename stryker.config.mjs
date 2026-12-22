import floors from "./mutation.floors.json" with { type: "json" };

/**
 * Stryker changes one thing at a time in each listed file and runs the test beside it. A change that
 * no test notices is a rule nobody checks.
 *
 * Never point it at vitest.config.ts, and keep the pool on "forks". Stryker otherwise runs tests in
 * worker threads, where changing HOME has no effect: a trial run overwrote a developer's real login.
 */
export default {
  mutate: Object.keys(floors),
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  vitest: { configFile: "vitest.mutation.config.ts", pool: "forks" },
  concurrency: 4,
  // Values built once at import, such as schemas, would each need a fresh process.
  ignoreStatic: true,
  ignorePatterns: ["state"],
  tempDirName: "state/stryker",
  cleanTempDir: "always",
  reporters: ["clear-text"],
  clearTextReporter: { logTests: false, reportTests: false },
};
