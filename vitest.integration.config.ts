import { defineConfig } from "vitest/config";
import { provisionIsolatedTestDatabases } from "./scripts/test-postgres";

export default defineConfig(async () => {
  const provisioned = await provisionIsolatedTestDatabases();
  const envVars = {
    TEST_CONTROL_DB_URL: provisioned.urls.CONTROL_DB,
    TEST_SHARD_0_URL: provisioned.urls.SHARD_0,
    TEST_SHARD_1_URL: provisioned.urls.SHARD_1,
  };

  Object.assign(process.env, envVars);

  let disposed = false;
  const cleanup = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    await provisioned.dispose();
  };

  return {
    plugins: [
      {
        name: "tx-agent-kit-postgres-integration-cleanup",
        configureVitest({
          vitest,
        }: {
          readonly vitest: {
            readonly onClose: (fn: () => Promise<void>) => void;
          };
        }) {
          vitest.onClose(cleanup);
        },
      },
    ],
    test: {
      name: "integration",
      environment: "node",
      include: ["{apps,packages}/**/*.integration.test.ts"],
      exclude: ["**/node_modules/**", "apps/web/**"],
      setupFiles: ["./scripts/test-setup.ts"],
      env: envVars,
      fileParallelism: false,
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  };
});
