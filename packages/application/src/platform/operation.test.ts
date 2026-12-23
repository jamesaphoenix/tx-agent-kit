import { controlTables } from "@domains/organization";
import { authDatabaseProvider, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Schema } from "effect";
import { expect, it, vi } from "vitest";
import { createAuth } from "./auth";
import type { ApplicationContext } from "./context";
import { implement } from "./operation";
import { rootBodyContract, WRITE } from "./contract";
import type { RequestFields } from "./request";

const testContract = rootBodyContract("POST", {
  id: "test",
  group: "test",
  command: "test create",
  path: "/api/test",
  access: "public",
  effects: WRITE,
  body: Schema.Struct({ count: Schema.Number }),
  output: Schema.Struct({ count: Schema.Number.pipe(Schema.check(Schema.isFinite())) }),
});

it("validates input before invoking business logic and rejects invalid adapter results", async () => {
  const handler = vi.fn(() => Effect.succeed({ count: 1 }));
  const operation = implement(testContract, handler);
  const context: ApplicationContext = {
    env,
    auth: createAuth({
      schemaOnly: authDatabaseProvider,
      organizationSchema: controlTables,
      secret: "operation-test-secret-not-a-runtime-secret",
      baseURL: "http://localhost:3310",
    }),
    policyCatalog: [],
  };
  const execute = (fields: RequestFields) =>
    run(Effect.flatMap(operation.decode(fields), (call) => call.run(context)));
  await expect(execute({ count: "wrong" })).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(execute({ count: 1, cuont: 2 })).rejects.toMatchObject({
    code: "invalid",
    message: expect.stringContaining("cuont"),
  });
  expect(handler).not.toHaveBeenCalled();
  handler.mockReturnValue(Effect.succeed({ count: NaN }));
  await expect(execute({ count: 1 })).rejects.toMatchObject({
    code: "unavailable",
    cause: { message: expect.stringContaining('["count"]') },
  });
});

// These negative cases protect compile-time guarantees at the dynamic catalog seam.
implement(testContract, (_c, input) => Effect.succeed({ count: input.count }));
implement(testContract, () =>
  // @ts-expect-error Operation output must match its declared schema.
  Effect.succeed({ count: "wrong" }),
);
implement(testContract, () =>
  // Deliberate negative type fixture: both Effect diagnostics are expected here.
  // @ts-expect-error Expected failures belong to the typed DomainError channel.
  // @effect-diagnostics-next-line missingEffectError:off globalErrorInEffectFailure:off
  Effect.fail(new Error("untyped")),
);
