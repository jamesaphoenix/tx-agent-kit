import { defineConfig, type TestProjectConfiguration } from "vitest/config";

function parseRequestedProjects(argv: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--project" || arg === "-p") {
      const next = argv[index + 1];
      if (next) {
        for (const part of next.split(",")) {
          const trimmed = part.trim();
          if (trimmed.length > 0) names.add(trimmed);
        }
        index += 1;
      }
    } else if (arg?.startsWith("--project=")) {
      for (const part of arg.slice("--project=".length).split(",")) {
        const trimmed = part.trim();
        if (trimmed.length > 0) names.add(trimmed);
      }
    }
  }
  return names;
}

const requested = parseRequestedProjects(process.argv.slice(2));
const includeAll =
  process.env.VITEST_ALL_PROJECTS === "1" ||
  [...requested].some((pattern) => pattern.includes("*"));

function shouldInclude(name: string): boolean {
  return includeAll || requested.has(name);
}

export default defineConfig(async () => {
  const projects: TestProjectConfiguration[] = [
    {
      test: {
        name: "unit",
        environment: "node",
        include: [
          "{apps,packages,scripts}/**/*.test.ts",
          "{apps,packages,scripts}/**/*.test.tsx",
        ],
        exclude: [
          "apps/web/**",
          "packages/tooling/lint/**/*.test.ts",
          "**/*.integration.test.ts",
          "**/*.integration.test.tsx",
          "**/*.observability.test.ts",
          "**/*.build.test.ts",
          "**/*.native.test.ts",
          "**/*.hermetic.test.ts",
          "**/*.browser.test.ts",
          "**/node_modules/**",
        ],
      },
    },
    {
      test: {
        name: "lint",
        environment: "node",
        include: ["packages/tooling/lint/**/*.test.ts"],
      },
    },
    "./apps/web/vitest.config.ts",
  ];

  let workerCleanup: (() => Promise<void>) | undefined;

  if (shouldInclude("worker") || shouldInclude("observability")) {
    const { provisionIsolatedTestDatabases } = await import(
      "./scripts/test-postgres"
    );
    const provisioned = await provisionIsolatedTestDatabases();
    const envVars = {
      TEST_CONTROL_DB_URL: provisioned.urls.CONTROL_DB,
      TEST_SHARD_0_URL: provisioned.urls.SHARD_0,
      TEST_SHARD_1_URL: provisioned.urls.SHARD_1,
    };

    Object.assign(process.env, envVars);

    let disposed = false;
    workerCleanup = async (): Promise<void> => {
      if (disposed) return;
      disposed = true;
      await provisioned.dispose();
    };

    for (const [name, include] of Object.entries({
      worker: ["apps/worker/src/**/*.native.test.ts"],
      // Needs the telemetry stack that `pnpm test:observability` starts.
      observability: ["apps/{api,worker}/src/**/*.observability.test.ts"],
    })) {
      if (!shouldInclude(name)) continue;
      projects.push({
        test: {
          name,
          environment: "node",
          include,
          setupFiles: ["./scripts/test-setup.ts"],
          env: envVars,
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      });
    }
  }

  if (shouldInclude("hermetic")) {
    projects.push({
      test: {
        name: "hermetic",
        environment: "node",
        include: [
          "apps/worker/src/**/*.hermetic.test.ts",
          "packages/local-runtime/src/**/*.hermetic.test.ts",
        ],
        fileParallelism: false,
        testTimeout: 120_000,
        hookTimeout: 120_000,
      },
    });
  }

  if (shouldInclude("integration")) {
    projects.push("./vitest.integration.config.ts");
  }

  return {
    plugins: workerCleanup
      ? [
          {
            name: "tx-agent-kit-postgres-worker-cleanup",
            configureVitest({
              vitest,
            }: {
              readonly vitest: {
                readonly onClose: (fn: () => Promise<void>) => void;
              };
            }) {
              vitest.onClose(workerCleanup);
            },
          },
        ]
      : [],
    test: {
      projects,
    },
  };
});
