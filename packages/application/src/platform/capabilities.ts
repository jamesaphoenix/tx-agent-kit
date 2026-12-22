import type { Actor, DomainError, EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { CapabilitySchema } from "../features/auth/contract";
import { resolveAuthorizationSnapshot, type Selection } from "./authorization";
import type { OperationContract } from "./contract";
import { evaluateOperationAccess } from "./operation-access";
import { exposed, type Surface } from "./policy";

export const Capability = CapabilitySchema;
export type Capability = typeof Capability.Type;

const surfaces: readonly Surface[] = ["api", "sdk", "cli", "mcp"];

/**
 * Resolve actor, membership, workspace assignment, and system-admin state ONCE,
 * then evaluate every operation's capability synchronously in memory.
 */
export const discoverCapabilities = (
  env: EdgeEnv,
  actor: Actor,
  selection: Selection,
  catalog: readonly OperationContract[],
): Effect.Effect<Capability[], DomainError> =>
  Effect.gen(function* () {
    const visible = catalog.filter(
      (operation) => exposed(operation, "api") && !operation.protocol,
    );
    const checkSystemAdmin = visible.some(
      (operation) => operation.access === "systemAdmin",
    );
    const snapshot = yield* resolveAuthorizationSnapshot(
      env,
      actor,
      selection,
      { checkSystemAdmin },
    );

    const capabilities: Capability[] = [];
    for (const operation of visible) {
      const decision = evaluateOperationAccess(snapshot, operation);
      if (!decision.allowed) continue;
      capabilities.push({
        id: operation.id,
        command: operation.command,
        method: operation.method,
        path: operation.path,
        access: operation.access,
        effects: operation.effects,
        status: decision.status,
        surfaces: surfaces.filter((surface) => exposed(operation, surface)),
      });
    }
    return capabilities;
  });
