import { Credits } from "@domains/credits";
import { EmailDelivery, emailDeliveryLayer } from "@domains/email";
import { controlTables } from "@domains/organization/schema";
import {
  attempt,
  failure,
  observe,
  provideScoped,
  run,
  writeLog,
  type Actor,
  type DomainError,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { Effect, type Layer } from "effect";
import { createAuth } from "./platform/auth";
import { AuthService, authenticationLayer } from "./platform/authentication";
import { authorizeOperation, type Selection } from "./platform/authorization";
import { authorize, inTenant, type ApplicationContext } from "./platform/context";
import type { OperationContract } from "./platform/contract";
import type { Call, Implementation } from "./platform/operation";
import {
  operations,
  operationsById,
  type OperationById,
  type OperationId,
} from "./operations";
import { exposed } from "./platform/policy";
import type { RequestFields } from "./platform/request";
import { isUntracedOperation } from "./platform/untraced";

/** operationsById, typed so that an id leads to the result of its own operation. */
const implementations: {
  readonly [Id in OperationId]: Implementation<never, OperationById[Id]["output"]["Type"]>;
} = operationsById;

const buildApplicationAuth = (env: AppEnv, email: Layer.Layer<EmailDelivery>) => {
  const cookiePrefix =
    env.ENVIRONMENT === "local" && env.WORKTREE_ID
      ? `tx-${env.WORKTREE_ID}`
      : undefined;
  return createAuth({
    log: (entry) => void writeLog(env, entry),
    isLocal: env.ENVIRONMENT === "local",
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
};

/** Better Auth only knows sessions, so an API key or OAuth token gets one for the length of its call. */
const withCredentialSession = <A>(
  auth: ReturnType<typeof createAuth>,
  actor: Actor,
  use: (scopedActor: Actor) => Effect.Effect<A, DomainError>,
): Effect.Effect<A, DomainError> =>
  Effect.gen(function* () {
    const { internalAdapter } = yield* attempt(() => auth.$context);
    return yield* Effect.acquireUseRelease(
      attempt(() =>
        internalAdapter.createSession(actor.userId, true, {
          expiresAt: new Date(Date.now() + 60_000),
        }),
      ),
      ({ token }) =>
        use({
          ...actor,
          headers: new Headers({ authorization: `Bearer ${token}` }),
        }),
      // Nobody else has this token and it expires in a minute, so failing here fails nothing.
      ({ token }) =>
        Effect.ignore(attempt(() => internalAdapter.deleteSession(token)), {
          log: "Warn",
          message: "The session of an API call was not deleted",
        }),
    );
  });

export const createApplication = (
  env: AppEnv,
  infrastructure: { email?: Layer.Layer<EmailDelivery> } = {},
) => {
  const email =
    infrastructure.email ??
    emailDeliveryLayer({
      local: env.ENVIRONMENT === "local",
      ...(env.RESEND_API_KEY !== undefined ? { apiKey: env.RESEND_API_KEY } : {}),
      ...(env.EMAIL_FROM !== undefined ? { from: env.EMAIL_FROM } : {}),
    });
  const auth = buildApplicationAuth(env, email);
  const authLayer = authenticationLayer(auth, env);
  const authenticate = (headers: Headers) =>
    provideScoped(
      AuthService.use((s) => s.authenticate(headers)),
      authLayer,
    );

  const authorizeForExecution = (
    operation: OperationContract,
    selection: Selection,
    supplied: Actor | undefined,
    preAuthenticated: boolean,
  ): Effect.Effect<Actor | undefined, DomainError> =>
    Effect.gen(function* () {
      const actor =
        supplied && !preAuthenticated
          ? yield* authenticate(supplied.headers)
          : supplied;
      if (supplied?.userId !== actor?.userId)
        return yield* failure("unauthorized", "Identity does not match the session.");
      if (!exposed(operation, "api"))
        return yield* failure("not_found", "Unknown operation.");
      const permission = yield* authorizeOperation(env, actor, operation, selection);
      if (permission !== "allowed")
        return yield* failure("invalid", "Organization or workspace context is required.");
      return actor;
    });

  const contextFor = (actor: Actor | undefined): ApplicationContext => ({
    env,
    auth,
    policyCatalog: operations,
    ...(actor ? { actor } : {}),
  });

  const withContext = <A>(
    actor: Actor | undefined,
    use: (context: ApplicationContext) => Effect.Effect<A, DomainError>,
  ): Effect.Effect<A, DomainError> =>
    actor?.credential
      ? withCredentialSession(auth, actor, (scoped) => use(contextFor(scoped)))
      : use(contextFor(actor));

  const perform = <A>(
    operation: OperationContract,
    call: Effect.Effect<Call<A>, DomainError>,
    supplied: Actor | undefined,
    preAuthenticated: boolean,
  ): Effect.Effect<A, DomainError> => {
    const program = Effect.gen(function* () {
      const { selection, run } = yield* call;
      const actor = yield* authorizeForExecution(
        operation,
        selection,
        supplied,
        preAuthenticated,
      );
      return yield* withContext(actor, run);
    });
    return isUntracedOperation(operation.id)
      ? program
      : observe(program, `application.${operation.id}`, env);
  };

  /** Runs an operation on input that the HTTP API has already decoded. */
  const invoke = <Input, Output>(
    operation: Implementation<Input, Output>,
    input: NoInfer<Input>,
    supplied?: Actor,
    options?: { readonly preAuthenticated?: boolean },
  ): Effect.Effect<Output, DomainError> =>
    perform(
      operation,
      Effect.sync(() => operation.prepare(input)),
      supplied,
      options?.preAuthenticated ?? false,
    );

  /** Runs an operation by its id, on input that nobody has checked yet. */
  const execute = <Id extends OperationId>(
    id: Id,
    fields: RequestFields,
    supplied?: Actor,
  ): Effect.Effect<OperationById[Id]["output"]["Type"], DomainError> => {
    const operation = implementations[id];
    return perform(operation, operation.decode(fields), supplied, false);
  };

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
