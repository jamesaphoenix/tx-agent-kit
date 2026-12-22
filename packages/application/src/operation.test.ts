import { controlTables } from "@tx-agent-kit/organization";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Schema } from "effect";
import { expect, it, vi } from "vitest";
import { createAuth } from "./auth";
import type { ApplicationContext } from "./context";
import { op } from "./operation";

it("validates input before invoking business logic and rejects invalid adapter results", async () => {
  const handler = vi.fn(() => Effect.succeed({ count: 1 }));
  const operation = op(
    "test",
    "test get",
    "POST",
    "/test",
    Schema.Struct({ count: Schema.Number }),
    Schema.Struct({
      count: Schema.Number.pipe(Schema.check(Schema.isFinite())),
    }),
    handler,
    { public: true },
  );
  const context: ApplicationContext = {
    env,
    auth: createAuth({
      schemaOnly: true,
      organizationSchema: controlTables,
      secret: "operation-test-secret-not-a-runtime-secret",
      baseURL: "http://localhost:3310",
    }),
  };
  await expect(
    run(operation.execute(context, { count: "wrong" })),
  ).rejects.toMatchObject({ code: "invalid" });
  expect(handler).not.toHaveBeenCalled();
  handler.mockReturnValue(Effect.succeed({ count: NaN }));
  await expect(
    run(operation.execute(context, { count: 1 })),
  ).rejects.toMatchObject({ code: "unavailable" });
});

// These negative cases protect compile-time guarantees at the dynamic catalog seam.
const fields = Schema.Struct({ count: Schema.Number });
op("typed", "test typed", "POST", "/typed", fields, fields, (_c, input) =>
  Effect.succeed({ count: input.count }),
);
op("wrong", "test typed", "POST", "/wrong", fields, fields, () =>
  // @ts-expect-error Operation output must match its declared schema.
  Effect.succeed({ count: "wrong" }),
);
op("wrong-error", "test typed", "POST", "/wrong-error", fields, fields, () =>
  // Deliberate negative type fixture: both Effect diagnostics are expected here.
  // @ts-expect-error Expected failures belong to the typed DomainError channel.
  // @effect-diagnostics-next-line missingEffectError:off globalErrorInEffectFailure:off
  Effect.fail(new Error("untyped")),
);
