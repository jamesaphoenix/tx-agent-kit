import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Fiber, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock, TestConsole } from "effect/testing";
import { afterAll, expect } from "vitest";
import { loginProfileWithDeviceFlow } from "./login";
import { ProfileFolder } from "./profiles";

const folder = mkdtempSync(join(tmpdir(), "cli-login-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** The code that the CLI asks a person to enter. */
const shownCode = Effect.gen(function* () {
  while (true) {
    const code = /Code: (\S+)/.exec((yield* TestConsole.errorLines).join("\n"))?.[1];
    if (code) return code;
    yield* TestClock.withLive(Effect.sleep("10 millis"));
  }
});

layer(Layer.merge(NodeServices.layer, FetchHttpClient.layer))((it) => {
  it.effect("logs in once a person has approved it in the browser", () =>
    Effect.gen(function* () {
      const { app, actor } = yield* createTenantScenario(env, {
        email: `${crypto.randomUUID()}@example.test`,
      });
      const login = yield* Effect.forkChild(
        loginProfileWithDeviceFlow("staging", env.APP_URL).pipe(
          Effect.provideService(ProfileFolder, folder),
          Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
            app.auth.handler(new Request(input, init)),
          ),
        ),
      );
      const userCode = yield* shownCode;
      const { headers } = actor;
      yield* Effect.promise(() =>
        app.auth.api.deviceVerify({ headers, query: { user_code: userCode } }),
      );
      yield* Effect.promise(() => app.auth.api.deviceApprove({ headers, body: { userCode } }));
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(login);

      const { token } = JSON.parse(readFileSync(join(folder, "staging.json"), "utf8"));
      const caller = yield* app.authenticate(new Headers({ authorization: `Bearer ${token}` }));
      expect(caller?.userId).toBe(actor.userId);
    }),
  );
});
