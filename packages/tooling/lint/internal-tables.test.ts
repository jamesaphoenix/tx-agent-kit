import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  checkInternalTableLeaks,
  internalTableExports,
  scanInternalTableLeaks,
} from "./internal-tables";

it("discovers exported symbols from schema.internal.ts and flags browser/API leaks", () => {
  const record = internalTableExports(
    "packages/domains/auth/src/schema.internal.ts",
    `
    export const verification = pgTable("verification", {});
    export const session = pgTable("session", {});
    const secretTokens = pgTable("secret_tokens", {});
    export { secretTokens };
    `,
  );
  expect(record).toEqual({
    owner: "auth",
    path: "packages/domains/auth/src/schema.internal.ts",
    exportedSymbols: ["secretTokens", "session", "verification"],
  });
  if (record === undefined) throw new Error("expected an internal table record");

  const clean = checkInternalTableLeaks([record], [
    {
      path: "packages/domains/auth/src/api.ts",
      content: `import { user } from "./schema"; export const AuthApi = user;`,
    },
    {
      path: "packages/application/src/api.ts",
      content: `import { AuthApi } from "@tx-agent-kit/auth/api"; export { AuthApi };`,
    },
    {
      path: "apps/web/src/pages/login.ts",
      content: `import { AuthApi } from "@tx-agent-kit/application/api"; export { AuthApi };`,
    },
  ]);
  expect(clean).toEqual([]);

  const leaked = checkInternalTableLeaks([record], [
    {
      path: "packages/domains/auth/src/api.ts",
      content: `import { session } from "./schema.internal";`,
    },
    {
      path: "packages/application/src/api.ts",
      content: `import { verification } from "@tx-agent-kit/auth/schema.internal";`,
    },
    {
      path: "apps/web/src/pages/login.ts",
      content: `import { secretTokens } from "@tx-agent-kit/auth/schema";`,
    },
    {
      path: "apps/web/src/pages/other.ts",
      content: `const x = import("../../../packages/domains/auth/src/schema.internal");`,
    },
  ]);
  expect(leaked).toHaveLength(4);
});

it("scans a real repository fixture across domain api.ts, application api.ts, and apps/web/src", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "agent-kit-internal-tables-"));
  try {
    await mkdir(join(fixture, "packages/domains/billing/src"), {
      recursive: true,
    });
    await mkdir(join(fixture, "packages/application/src"), {
      recursive: true,
    });
    await mkdir(join(fixture, "packages/application/src/features/billing"), {
      recursive: true,
    });
    await mkdir(join(fixture, "apps/web/src/features/billing"), {
      recursive: true,
    });

    await writeFile(
      join(fixture, "packages/domains/billing/src/schema.internal.ts"),
      `export const webhookEvents = pgTable("billing_webhook_events", {});\n`,
    );
    await writeFile(
      join(fixture, "packages/domains/billing/src/api.ts"),
      `import { webhookEvents } from "./schema.internal"; export const x = webhookEvents;\n`,
    );
    await writeFile(
      join(fixture, "packages/application/src/api.ts"),
      `export const EdgeApi = {};\n`,
    );
    await writeFile(
      join(fixture, "packages/application/src/features/billing/contract.ts"),
      `import { webhookEvents } from "@tx-agent-kit/billing/schema.internal"; export const z = webhookEvents;\n`,
    );
    await writeFile(
      join(fixture, "apps/web/src/features/billing/billing-page.ts"),
      `import { webhookEvents } from "@tx-agent-kit/billing/schema.internal"; export const y = webhookEvents;\n`,
    );

    const failures = await scanInternalTableLeaks(fixture);
    expect(failures).toHaveLength(3);
    expect(failures[0]).toContain("packages/domains/billing/src/api.ts");
    expect(failures[1]).toContain(
      "packages/application/src/features/billing/contract.ts",
    );
    expect(failures[2]).toContain(
      "apps/web/src/features/billing/billing-page.ts",
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
