import { defineConfig } from "vitest/config";

/** Vitest makes the databases only when a test of such a project runs. */
const withDatabases = {
  globalSetup: ["./scripts/test-postgres.ts"],
  setupFiles: ["./scripts/test-setup.ts"],
  fileParallelism: false,
  testTimeout: 60_000,
  hookTimeout: 60_000,
};

// `pnpm test` runs unit, lint and web. `pnpm vitest run <file>` runs any one file.
export default defineConfig({
  test: {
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
          include: ["{apps/worker,packages/local-runtime}/src/**/*.hermetic.test.ts"],
          fileParallelism: false,
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
