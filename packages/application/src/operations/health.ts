import { Effect, Schema } from "effect";
import { op } from "../operation";
import { Empty } from "./shared";
export const healthOperations = {
  health: op(
    "health",
    "health",
    "GET",
    "/api/health",
    Empty,
    Schema.Struct({ ok: Schema.Boolean }),
    () => Effect.succeed({ ok: true }),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      protocol: "health",
      public: true,
    },
  ),
};
