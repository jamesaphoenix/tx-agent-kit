import { Effect, Schema } from "effect";
import { op } from "../operation";
import { Empty } from "./shared";
export const modulesPublicOperations = {
  getModules: op(
    "getModules",
    "modules list",
    "GET",
    "/api/modules",
    Empty,
    Schema.Array(Schema.String),
    (c) =>
      Effect.succeed(c.env.ENABLED_MODULES?.split(",").filter(Boolean) ?? []),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      public: true,
      group: "modulesPublic",
    },
  ),
};
