import { Organizations } from "@tx-agent-kit/organization";
import { OrganizationSchema } from "@tx-agent-kit/organization/api";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import { Empty, systemAdmin } from "./shared";

export const adminOperations = [
  op(
    "adminOrganizations",
    "admin organizations",
    "GET",
    "/api/admin/organizations",
    Empty,
    Schema.Array(OrganizationSchema),
    (c) =>
      Effect.gen(function* () {
        yield* systemAdmin(c);
        return yield* inControl(
          c.env,
          Organizations.use((s) => s.listAllOrganizations(100)),
          Organizations.Live,
        );
      }),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      access: "systemAdmin",
      module: "admin",
    },
  ),
];
