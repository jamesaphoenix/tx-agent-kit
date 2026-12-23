import { spawnSync } from "node:child_process";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { availablePort } from "@tx-agent-kit/local-runtime";

it("says why the API did not answer", async () => {
  const port = await Effect.runPromise(availablePort(0));
  const { status, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/observability-canary.ts", "--gcp"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GCP_PROJECT_ID: "example-project",
        CANARY_API_URL: `https://127.0.0.1:${port}`,
      },
    },
  );
  expect(stderr).toBe(`fetch failed: connect ECONNREFUSED 127.0.0.1:${port}\n`);
  expect(status).toBe(1);
}, 30_000);
