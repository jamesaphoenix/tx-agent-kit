import { callAuth, type Actor, type createApplication } from "@tx-agent-kit/application";
import {
  LocalRuntimeError,
  LocalSeed,
  type LocalPersona,
  type LocalPersonaContext,
} from "@tx-agent-kit/local-runtime";
import { Effect, Option } from "effect";
import { openLocalApplication } from "./open";

type Application = ReturnType<typeof createApplication>;

/** The organization and workspace that a command uses unless it names others. */
interface Place {
  readonly tenantId: string;
  readonly workspaceId: string;
}

const newLogin = (persona: LocalPersona): LocalPersonaContext => ({
  email: `${persona}@local.example.test`,
  password: crypto.randomUUID(),
});

/** Signs in with the saved login, made on first use, to where the persona worked last. */
const signIn = <E, R>(
  app: Application,
  root: string,
  persona: LocalPersona,
  /** Where it works until it picks another place. */
  home: (actor: Actor) => Effect.Effect<Place, E, R>,
) =>
  Effect.gen(function* () {
    const seed = yield* LocalSeed;
    const saved = yield* seed.readPersonaContext(root, persona);
    const { email, password, tenantId, workspaceId } = Option.getOrElse(saved, () =>
      newLogin(persona),
    );
    // Saved before the account exists, so a run that stops here can still sign in next time.
    if (Option.isNone(saved))
      yield* seed.writePersonaContext(root, persona, { email, password });

    const { api } = app.auth;
    const { token, user } = yield* callAuth(() =>
      api.signInEmail({ body: { email, password } }),
    ).pipe(
      Effect.catchIf(
        ({ code }) => code === "unauthorized",
        () =>
          callAuth(() =>
            api.signUpEmail({ body: { name: `Local ${persona}`, email, password } }),
          ),
      ),
    );
    if (!token)
      return yield* new LocalRuntimeError({
        code: "SESSION_FAILED",
        message: "Local session was not created.",
      });
    const actor: Actor = {
      userId: user.id,
      headers: new Headers({ authorization: `Bearer ${token}` }),
    };

    const homePlace = yield* home(actor);
    const place =
      tenantId && workspaceId
        ? yield* app
            .execute("getWorkspace", { tenantId, id: workspaceId }, actor)
            .pipe(
              Effect.as({ tenantId, workspaceId }),
              Effect.catchIf(
                ({ code }) => code === "not_found" || code === "forbidden",
                () => Effect.succeed(homePlace),
              ),
            )
        : homePlace;
    const login = { email, password, ...place };
    yield* seed.writePersonaContext(root, persona, login);
    return { actor, login };
  });

/** The owner's first organization, with a workspace and test credits. */
const ownHome = (app: Application) => (owner: Actor) =>
  Effect.gen(function* () {
    const { items } = yield* app.execute("listOrganizations", { limit: 1 }, owner);
    const { id: tenantId } =
      items[0] ??
      (yield* app.execute(
        "createOrganization",
        { name: "Development organization", slug: "development" },
        owner,
      ));
    const workspaces = yield* app.execute("listWorkspaces", { tenantId }, owner);
    const { id: workspaceId } =
      workspaces[0] ??
      (yield* app.execute(
        "createWorkspace",
        { tenantId, name: "Development workspace" },
        owner,
      ));
    // Not an operation, so no API and no remote profile can do this.
    yield* app.seedLocalCredits(tenantId, owner);
    return { tenantId, workspaceId };
  });

const joinOwnerOrganization = (
  app: Application,
  owner: { readonly actor: Actor; readonly login: Place },
  persona: Exclude<LocalPersona, "owner">,
) =>
  ({ userId }: Actor) =>
    Effect.gen(function* () {
      const { tenantId, workspaceId } = owner.login;
      const { items } = yield* app.execute(
        "listMembers",
        { tenantId, filters: { userId: { eq: userId } } },
        owner.actor,
      );
      if (items.length === 0)
        yield* callAuth(() =>
          app.auth.api.addMember({
            body: { organizationId: tenantId, userId, role: persona },
          }),
        );
      yield* callAuth(() =>
        app.auth.api.addTeamMember({
          headers: owner.actor.headers,
          body: { organizationId: tenantId, teamId: workspaceId, userId },
        }),
      );
      return { tenantId, workspaceId };
    });

/** Signs a persona in. An admin and a member belong to the organization that the owner uses. */
export const signInPersona = (app: Application, root: string, persona: LocalPersona) =>
  Effect.gen(function* () {
    const owner = yield* signIn(app, root, "owner", ownHome(app));
    if (persona === "owner") return owner;

    return yield* signIn(app, root, persona, joinOwnerOrganization(app, owner, persona));
  });

export const seedLocalPersonas = (root: string, personas: readonly LocalPersona[]) =>
  Effect.gen(function* () {
    const { app } = yield* openLocalApplication(root);
    return yield* Effect.forEach(personas, (persona) =>
      Effect.map(signInPersona(app, root, persona), ({ login }) => ({
        persona,
        email: login.email,
        organization: login.tenantId,
        workspace: login.workspaceId,
      })),
    );
  }).pipe(Effect.scoped);
