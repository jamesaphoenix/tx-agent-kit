import { Effect } from "effect";
import { implement } from "../../platform/operation";
import { enabledModules } from "../../platform/operation-access";
import * as contract from "./contract";

export const modulesPublicOperations = {
  getModules: implement(contract.getModules, (c) => Effect.succeed([...enabledModules(c.env)])),
};
