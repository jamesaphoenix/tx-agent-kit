import { Effect } from "effect";
import { implement } from "../../operation";
import * as contract from "./contract";

export const healthOperations = {health: implement(contract.health, () => Effect.succeed({ ok: true }))};
