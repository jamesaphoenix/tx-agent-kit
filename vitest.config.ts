import { defineConfig } from "vitest/config";

/** Vitest makes the databases only when a test of such a project runs. Its files share them. */
const withDatabases = {
  globalSetup: ["./scripts/test-postgres.ts"],
  fileParallelism: false,
  // Without isolation the application loads once, not once for each file.
  isolate: false,
  // After the projects that use every core, when one command runs files of both kinds.
  sequence: { groupOrder: 1 },
  testTimeout: 60_000,
  hookTimeout: 60_000,
};

// `pnpm test` runs unit, lint and web. `pnpm vitest run <file>` runs any one file.
export default defineConfig({
  test: {
    // What one test replaces is back in place for the next one. Every project below inherits this.
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    // Some tests start git, a server or a linter. On a busy computer that takes more than five seconds.
    testTimeout: 30_000,
    projects: [
      {
        test: {
          name: "unit",
          include: ["{apps,packages,scripts}/**/*.test.ts"],
          exclude: [
            "**/node_modules/**",
            "apps/web/**",
            "packages/tooling/lint/**",
            "**/*.{integration,native,observability,hermetic,build,browser}.test.ts",
          ],
        },
      },
      { test: { name: "lint", include: ["packages/tooling/lint/**/*.test.ts"] } },
      "./apps/web/vitest.config.ts",
      {
        test: {
          name: "integration",
          include: ["{apps,packages}/**/*.integration.test.ts"],
          ...withDatabases,
        },
      },
      {
        test: {
          name: "worker",
          include: ["apps/worker/src/**/*.native.test.ts"],
          ...withDatabases,
        },
      },
      {
        // Needs the telemetry stack that `pnpm test:observability` starts.
        test: {
          name: "observability",
          include: ["apps/{api,worker}/src/**/*.observability.test.ts"],
          ...withDatabases,
        },
      },
      {
        test: {
          name: "hermetic",
          include: ["{apps,packages,scripts}/**/*.hermetic.test.ts"],
          fileParallelism: false,
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
