import {
  operationsById,
  type OperationId,
  type RequestFields,
} from "@tx-agent-kit/application";
import {
  LocalRuntimeError,
  LocalSeed,
  WorktreeState,
  worktreeUrls,
  type LocalPersona,
} from "@tx-agent-kit/local-runtime";
import { assertLocalEndpoint, errorText } from "@tx-agent-kit/runtime";
import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { decodeResult, executeInternalRemoteOperation } from "../transport";

/** Signs a persona in to the API that `pnpm dev` runs for this worktree. */
export const attachToApi = (root: string, persona: LocalPersona) =>
  Effect.gen(function* () {
    const state = yield* WorktreeState;
    const seed = yield* LocalSeed;
    const http = yield* HttpClient.HttpClient;
    const worktree = Option.getOrUndefined(yield* state.readWorktreeContext(root));
    const login = Option.getOrUndefined(yield* seed.readPersonaContext(root, persona));
    if (!worktree || !login?.tenantId || !login.workspaceId)
      return yield* new LocalRuntimeError({
        code: "PERSONA_NOT_SEEDED",
        message: `There is no local ${persona} yet. Run pnpm cli dev seed --all.`,
      });

    const { apiUrl, webUrl } = worktreeUrls(worktree.ports);
    // Another worktree can hold the port by now, and must not be sent the password.
    yield* Effect.tryPromise({
      try: () => assertLocalEndpoint(apiUrl, worktree.id),
      catch: (error) =>
        new LocalRuntimeError({
          code: "LOCAL_ENDPOINT_MISMATCH",
          message: `The API of this worktree does not answer at ${apiUrl}: ${errorText(error)}. Restart pnpm dev.`,
        }),
    });
    const { email, password, tenantId, workspaceId } = login;
    const { token } = yield* HttpClientRequest.post(`${apiUrl}/api/auth/sign-in/email`).pipe(
      HttpClientRequest.setHeader("origin", webUrl),
      HttpClientRequest.bodyJson({ email, password }),
      Effect.flatMap(http.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(
        HttpClientResponse.schemaBodyJson(Schema.Struct({ token: Schema.String })),
      ),
      Effect.mapError(
        (error) =>
          new LocalRuntimeError({
            code: "ATTACH_LOGIN_FAILED",
            message: `Unable to sign the local ${persona} in: ${errorText(error)}`,
          }),
      ),
    );

    const execute = <Id extends OperationId>(id: Id, input: RequestFields) =>
      executeInternalRemoteOperation(apiUrl, token, operationsById[id], input).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.flatMap((result) => decodeResult(operationsById[id].output, result)),
      );
    return {
      execute,
      login: { email, password, tenantId, workspaceId },
      env: undefined,
    };
  });
