import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./no-swallowed-errors.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ cwd: process.cwd() }).run("no-swallowed-errors", rule, {
  valid: [
    // Logged, passed on or checked
    'try { read(); } catch (error) { if (error.code !== "ENOENT") throw error; }',
    "load().catch((error) => log(error));",
    "load().catch(report);",
    "load().then(save, (error) => log(error));",
    'server.on("error", (error) => log(error));',
    "Effect.tryPromise({ try: () => load(), catch: (cause) => new LoadFailed({ cause }) });",
    "Effect.match(program, { onSuccess: show, onFailure: (error) => Failed({ error }) });",
    'program.pipe(Effect.ignore({ log: "Warn", message: "The cache was not filled" }));',
    'Effect.ignore(program, { log: "Warn" });',
    "deliver({ onFailure: (_event, error) => log(error) });",
    // `tapError` passes the error on
    "program.pipe(Effect.tapError(() => stop));",
    // Named
    'program.pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));',
    "program.pipe(Effect.catchIf(isMissing, () => Effect.void));",
    // Not about an error
    'server.on("close", () => stop());',
    "load().then(() => done());",
    'Flag.string("name").pipe(Flag.option);',
  ],
  invalid: [
    "try { read(); } catch { useDefault(); }",
    "try { read(); } catch (_error) { useDefault(); }",
    "load().catch(() => undefined);",
    "load().catch((_error) => undefined);",
    "load().catch(function () {});",
    "load().then(save, () => undefined);",
    'server.on("error", () => {});',
    'socket.once("error", (_error) => stop());',
    "Effect.tryPromise({ try: () => load(), catch: () => new LoadFailed() });",
    "Effect.tryPromise({ try: () => load(), catch() { return new LoadFailed(); } });",
    "Effect.match(program, { onSuccess: show, onFailure: () => Failed() });",
    "deliver({ onFailure: (_event, _error) => stop() });",
    "Effect.mapError(program, () => new LoadFailed());",
    "program.pipe(Effect.catch(() => Effect.void));",
    "program.pipe(Effect.catchCause((_cause) => Effect.void));",
    "program.pipe(Effect.ignore);",
    'Effect.ignore(program, { message: "The cache was not filled" });',
    "program.pipe(Effect.option);",
    "program.pipe(Effect.orElseSucceed(() => []));",
  ].map((code) => ({ code, errors: 1 })),
});
