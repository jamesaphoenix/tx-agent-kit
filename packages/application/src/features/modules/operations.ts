import { Effect } from "effect";
import { implement } from "../../operation";
import * as contract from "./contract";

export const modulesPublicOperations = {
  getModules: implement(contract.getModules, (c) =>
    Effect.succeed(c.env.ENABLED_MODULES?.split(",").filter(Boolean) ?? []),
  ),
};
