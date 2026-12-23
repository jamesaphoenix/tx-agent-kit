// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { unavailableResponse } from "@tx-agent-kit/runtime/errors";
import { Context, Effect, Layer } from "effect";
import { vi } from "vitest";
import { AuthClient, AuthClientLive, type AuthClientShape } from "./auth-client";

type Answer = Effect.Success<ReturnType<AuthClientShape[keyof AuthClientShape]>>;

const calls: ReadonlyArray<
  readonly [keyof AuthClientShape, (auth: AuthClientShape) => Effect.Effect<Answer, Error>]
> = [
  ["signIn", (auth) => auth.signIn({ email: "a@example.test", password: "password-1234" })],
  ["signInSocial", (auth) => auth.signInSocial({ provider: "google" })],
  ["signUp", (auth) => auth.signUp({ name: "A", email: "a@example.test", password: "password-1234" })],
  ["signOut", (auth) => auth.signOut()],
  ["getSession", (auth) => auth.getSession()],
  ["updateUser", (auth) => auth.updateUser({ name: "B" })],
  [
    "changePassword",
    (auth) =>
      auth.changePassword({ currentPassword: "old", newPassword: "new", revokeOtherSessions: true }),
  ],
  ["listSessions", (auth) => auth.listSessions()],
  ["revokeSession", (auth) => auth.revokeSession("token-1")],
  ["setActiveOrganization", (auth) => auth.setActiveOrganization("org-1")],
  ["requestPasswordReset", (auth) => auth.requestPasswordReset({ email: "a@example.test", redirectTo: "/" })],
  ["resetPassword", (auth) => auth.resetPassword({ token: "token-1", newPassword: "new" })],
  ["verifyDeviceCode", (auth) => auth.verifyDeviceCode("ABCD")],
  ["consentOAuth", (auth) => auth.consentOAuth({ accept: true, oauthQuery: "client_id=1" })],
];

/** Calls the real client; `answer` stands in for the server. */
const ask = <A, E>(
  answer: (request: Request) => Response,
  call: (auth: AuthClientShape) => Effect.Effect<A, E>,
) => {
  vi.stubGlobal("fetch", async (address: URL, init: RequestInit) => answer(new Request(address, init)));
  return Layer.build(AuthClientLive).pipe(
    Effect.flatMap((services) => call(Context.get(services, AuthClient))),
    Effect.scoped,
  );
};

describe("The client of the sign-in library", () => {
  it.effect.each(calls)("%s says why the server refused", ([, call]) =>
    Effect.gen(function* () {
      const refused = () => Response.json({ code: "NO", message: "made-up reason" }, { status: 400 });
      const error = yield* Effect.flip(ask(refused, call));
      expect(error).toMatchObject({ code: "NO", message: "made-up reason" });
    }),
  );

  it.effect.each(calls)("%s says that the service is not available", ([, call]) =>
    Effect.gen(function* () {
      const { message } = yield* Effect.flip(ask(() => unavailableResponse(), call));
      expect(message).toBe("The service is temporarily unavailable. Please try again.");
    }),
  );

  it.effect.each(calls)("%s says that nobody answered", ([, call]) =>
    Effect.gen(function* () {
      const offline = () => {
        throw new TypeError("Failed to fetch");
      };
      const { message } = yield* Effect.flip(ask(offline, call));
      expect(message).toBe("The server did not answer. Check your connection and try again.");
    }),
  );

  it.effect("says what is wrong with a device code", () =>
    Effect.gen(function* () {
      const wrong = () =>
        Response.json(
          { error: "invalid_request", error_description: "Invalid user code" },
          { status: 400 },
        );
      const { message } = yield* Effect.flip(ask(wrong, (auth) => auth.verifyDeviceCode("ABCD")));
      expect(message).toBe("Invalid user code");
    }),
  );

  it.effect("approves a device code once the server knows it", () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const approving = ({ method, url }: Request) => {
        requests.push(`${method} ${url.slice(url.indexOf("/api/"))}`);
        return Response.json({});
      };
      yield* ask(approving, (auth) => auth.verifyDeviceCode("AB&CD"));
      expect(requests).toEqual([
        "GET /api/auth/device?user_code=AB%26CD",
        "POST /api/auth/device/approve",
      ]);
    }),
  );

  it.effect("hands on where the server sends the browser", () =>
    Effect.gen(function* () {
      const signIn = (auth: AuthClientShape) =>
        auth.signIn({ email: "a@example.test", password: "password-1234" });
      const url = "https://app.example.test/callback";
      expect(yield* ask(() => Response.json({ token: "t", url }), signIn)).toEqual({ url });
      expect(yield* ask(() => Response.json({ token: "t" }), signIn)).toEqual({});
    }),
  );

  it.effect("reads who is signed in, and nobody", () =>
    Effect.gen(function* () {
      const time = "2026-10-01T10:00:00.000Z";
      const user = { id: "user-1", email: "a@example.test", name: "A" };
      const session = { id: "session-1", token: "token-1", updatedAt: time };
      const getSession = (auth: AuthClientShape) => auth.getSession();
      expect(
        yield* ask(() => Response.json({ user, session: { ...session, expiresAt: time } }), getSession),
      ).toEqual({
        user: { ...user, image: null },
        session: { ...session, activeOrganizationId: null },
      });
      expect(yield* ask(() => Response.json(null), getSession)).toBeNull();
      expect(
        yield* ask(() => Response.json([{ ...session, expiresAt: time }]), (auth) => auth.listSessions()),
      ).toEqual([session]);
    }),
  );
});
