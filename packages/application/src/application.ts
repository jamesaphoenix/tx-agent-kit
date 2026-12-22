import { Credits } from "@tx-agent-kit/credits";
import { EmailDelivery, emailDeliveryLayer } from "@tx-agent-kit/email";
import { controlTables } from "@tx-agent-kit/organization/schema";
import {
  attempt,
  failure,
  observe,
  provideScoped,
  run,
  traceCarrier,
  type Actor,
  type DomainError,
  type EdgeEnv,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { Effect, Schema, type Layer } from "effect";
import { createAuth } from "./platform/auth";
import { AuthService, authenticationLayer } from "./platform/authentication";
import { authorizeOperation } from "./platform/authorization";
import { authorize, inTenant, type ApplicationContext } from "./platform/context";
import type { DecodedScope } from "./platform/operation";
import type { OperationContract } from "./platform/contract";
import {
  operations,
  operationsById,
  type Operation,
  type OperationById,
  type OperationId,
  type OperationResult,
} from "./operations";
import { exposed } from "./platform/policy";
import { isUntracedOperation } from "./platform/untraced";

const operationsIndex = new Map<string, Operation>(
  operations.map((operation) => [operation.id, operation]),
);

const extractInputScope = (value: object): DecodedScope => {
  const tenantId =
    "tenantId" in value && typeof value.tenantId === "string"
      ? value.tenantId
      : undefined;
  const workspaceId =
    "workspaceId" in value && typeof value.workspaceId === "string"
      ? value.workspaceId
      : undefined;
  return {
    ...(tenantId !== undefined ? { tenantId } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  };
};

export const createApplication = (
  env: EdgeEnv,
  infrastructure: {
    email?: Layer.Layer<EmailDelivery>;
    trace?: TraceCarrier;
  } = {},
) => {
  const resendApiKey =
    env.ENVIRONMENT === "local" && env.LOCAL_EXTERNAL_EFFECTS !== "true"
      ? undefined
      : env.RESEND_API_KEY;
  const email =
    infrastructure.email ??
    emailDeliveryLayer({
      local: env.ENVIRONMENT === "local",
      ...(resendApiKey !== undefined ? { apiKey: resendApiKey } : {}),
      ...(env.EMAIL_FROM !== undefined ? { from: env.EMAIL_FROM } : {}),
    });
  const cookiePrefix =
    env.ENVIRONMENT === "local" && env.WORKTREE_ID
      ? `tx-${env.WORKTREE_ID}`
      : undefined;
  const auth = createAuth({
    control: env.CONTROL_DB,
    operationScopes: operations
      .filter((operation) => !operation.protocol)
      .map((operation) => `op:${operation.id}`),
    organizationSchema: controlTables,
    secret: env.AUTH_SECRET,
    ...(cookiePrefix !== undefined ? { cookiePrefix } : {}),
    baseURL: env.APP_URL,
    // Better Auth owns this Promise callback; unwrap a typed Effect at its vendor boundary.
    sendEmail: (to, subject, text, key) =>
      run(
        provideScoped(
          EmailDelivery.use((s) => s.send(to, subject, text, key)),
          email,
        ),
      ),
    ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          },
        }
      : {}),
  });
  const authLayer = authenticationLayer(auth, env);
  const authenticate = (headers: Headers) =>
    provideScoped(
      AuthService.use((s) => s.authenticate(headers)),
      authLayer,
    );

  const authorizeForExecution = (
    operation: OperationContract,
    scope: DecodedScope,
    supplied?: Actor,
    preAuthenticated = false,
  ): Effect.Effect<Actor | undefined, DomainError> =>
    Effect.gen(function* () {
      const actor = supplied
        ? preAuthenticated
          ? supplied
          : yield* authenticate(supplied.headers)
        : undefined;
      if (operation.access !== "public" && !actor)
        return yield* failure("unauthorized", "Please sign in to continue.");
      if (actor && supplied?.userId !== actor.userId)
        return yield* failure("unauthorized", "Identity does not match the session.");
      if (!exposed(operation, "api"))
        return yield* failure("not_found", "Unknown operation.");
      const permission = yield* authorizeOperation(env, actor, operation, {
        ...(scope.tenantId !== undefined ? { tenantId: scope.tenantId } : {}),
        ...(scope.workspaceId !== undefined
          ? { workspaceId: scope.workspaceId }
          : {}),
      });
      if (permission !== "allowed")
        return yield* failure("invalid", "Organization or workspace context is required.");
      return actor;
    });

  const withDelegatedContext = <A>(
    actor: Actor | undefined,
    runWithContext: (
      context: ApplicationContext,
    ) => Effect.Effect<A, DomainError>,
  ): Effect.Effect<A, DomainError> => {
    if (!actor?.credential) {
      return runWithContext({
        env,
        auth,
        policyCatalog: operations,
        ...(actor ? { actor } : {}),
      });
    }
    return Effect.gen(function* () {
      // Delegate only after authenticating the original credential, and release on success, failure or interruption.
      const adapter = (yield* attempt(() => auth.$context)).internalAdapter;
      return yield* Effect.acquireUseRelease(
        attempt(() =>
          adapter.createSession(actor.userId, true, {
            expiresAt: new Date(Date.now() + 60000),
          }),
        ),
        (session) =>
          runWithContext({
            env,
            auth,
            policyCatalog: operations,
            actor: {
              ...actor,
              headers: new Headers({
                authorization: `Bearer ${session.token}`,
              }),
            },
          }),
        (session) =>
          attempt(() => adapter.deleteSession(session.token)).pipe(
            Effect.orDie,
          ),
      );
    });
  };

  const traceOperation = <A>(
    id: string,
    program: Effect.Effect<A, DomainError>,
    supplied?: Actor,
  ): Effect.Effect<A, DomainError> =>
    isUntracedOperation(id)
      ? program
      : observe(
          program,
          operationsIndex.has(id) ? `application.${id}` : "application.invalid",
          env,
          supplied ? traceCarrier(supplied.headers) : infrastructure.trace,
        );

  // runChecked returns the union of every operation's output, so the result is
  // narrowed back to this operation's output with its own schema guard.
  const outputOf = <S extends Schema.Top>(
    output: S,
    result: OperationResult<string>,
  ): Effect.Effect<S["Type"], DomainError> =>
    Schema.is(output)(result)
      ? Effect.succeed(result)
      : Effect.fail(failure("unavailable", "Operation returned an invalid result"));

  /**
   * Execute an operation whose input has already been decoded by an outer typed
   * boundary (such as Effect HttpApi) without re-decoding the input.
   */
  const invoke = <Op extends Operation>(
    operation: Op,
    decoded: Op["input"]["Type"],
    supplied?: Actor,
    options?: { readonly preAuthenticated?: boolean },
  ): Effect.Effect<Op["output"]["Type"], DomainError> =>
    traceOperation(
      operation.id,
      Effect.gen(function* () {
        const actor = yield* authorizeForExecution(
          operation,
          extractInputScope(decoded),
          supplied,
          options?.preAuthenticated ?? false,
        );
        const result = yield* withDelegatedContext(
          actor,
          (
            context: ApplicationContext,
          ): Effect.Effect<OperationResult<string>, DomainError> =>
            operation.runChecked(context, decoded),
        );
        return yield* outputOf(operation.output, result);
      }),
      supplied,
    );

  // unknown-input: the application transport entry validates raw input once with the selected operation schema.
  const execute = <Id extends OperationId>(
    id: Id,
    raw: unknown,
    supplied?: Actor,
  ): Effect.Effect<OperationById[Id]["output"]["Type"], DomainError> =>
    traceOperation(
      id,
      Effect.gen(function* () {
        const operation = operationsIndex.get(id);
        if (!operation)
          return yield* failure("not_found", `Unknown operation: ${id}`);
        // Decode raw once at the boundary, then execute the typed operation without re-decoding.
        const decoded = yield* Schema.decodeUnknownEffect(operation.input)(
          raw,
        ).pipe(Effect.mapError((error) => failure("invalid", error.message)));
        const actor = yield* authorizeForExecution(
          operation,
          extractInputScope(decoded),
          supplied,
          false,
        );
        const result = yield* withDelegatedContext(
          actor,
          (
            context: ApplicationContext,
          ): Effect.Effect<OperationResult<string>, DomainError> =>
            operation.runChecked(context, decoded),
        );
        return yield* outputOf(operationsById[id].output, result);
      }),
      supplied,
    );

  const seedLocalCredits = (tenantId: string, supplied: Actor) =>
    Effect.gen(function* () {
      if (env.ENVIRONMENT !== "local")
        return yield* failure("forbidden", "Fixtures are only available locally.");
      const current = yield* authenticate(supplied.headers);
      yield* authorize(env, current, tenantId, true);
      return yield* inTenant(
        env,
        tenantId,
        Credits.use((s) => s.grant("local-development-fixture", 1000)),
        Credits.Live,
      );
    });
  return { auth, authenticate, execute, invoke, seedLocalCredits };
};
