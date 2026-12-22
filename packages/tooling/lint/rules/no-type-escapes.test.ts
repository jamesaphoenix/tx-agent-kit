import { RuleTester } from "oxlint/plugins-dev";
import { resolve } from "node:path";
import { describe, it } from "vitest";
import rule from "./no-type-escapes.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const core = resolve(root, "packages/domains/notes/src/service.ts");
const listed = "packages/runtime/src/columns.ts";
const options = [{ legacy: [listed] }];

new RuleTester({ cwd: root }).run("no-type-escapes", rule, {
  valid: [
    { filename: core, code: "const isText = (value: string | number) => typeof value === 'string';" },
    { filename: core, code: 'import { Effect, pipe } from "effect";' },
    { filename: core, code: 'import { constVoid } from "effect/Function"; import { cast } from "./film.ts";' },
    { filename: core, code: 'import * as Effect from "effect/Effect";' },
    { filename: core, code: "const isNote = Schema.is(Note);" },
    { filename: core, code: "let user: User | undefined;" },
    { filename: core, code: "class Box { user: User | undefined; }" },
    { filename: core, code: "abstract class Port { abstract send(): void; }" },
    { filename: core, code: "declare global { interface Window { ready: boolean } }" },
    { filename: core, code: "const note = { id } satisfies Note;" },
    { filename: resolve(root, listed), code: "function f(a: string): A; function f(a: string) { return a; }", options },
    { filename: resolve(root, "packages/query/src/narrow.ts"), code: "const is = (value: Json): value is Note => true;" },
  ],
  invalid: [
    { filename: core, code: 'import { cast } from "effect/Function";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'import { cast as toUser, pipe } from "effect";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'import { hole } from "effect";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'import { Function } from "effect";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'import * as F from "effect/Function";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'import * as E from "effect";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'export { cast } from "effect/Function";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'export * from "effect/Function";', errors: [{ messageId: "cast" }] },
    { filename: core, code: 'const F = await import("effect/Function");', errors: [{ messageId: "cast" }] },
    { filename: core, code: "const isUser = (value: object): value is User => value !== null;", errors: [{ messageId: "predicate" }] },
    { filename: core, code: "function check(value: object): asserts value is User {}", errors: [{ messageId: "predicate" }] },
    { filename: core, code: "class A { ok(): this is B { return true; } }", errors: [{ messageId: "predicate" }] },
    { filename: core, code: "type Guard = (value: object) => value is User;", errors: [{ messageId: "predicate" }] },
    { filename: core, code: "let user!: User;", errors: [{ messageId: "definite" }] },
    { filename: core, code: "class Box { user!: User; }", errors: [{ messageId: "definite" }] },
    { filename: core, code: "class Box extends Base { declare user: User; }", errors: [{ messageId: "ambient" }] },
    { filename: core, code: "function cast(value: object): User; function cast(value: object) { return value; }", errors: [{ messageId: "overload" }] },
    { filename: core, code: "class A { cast(value: object): User; cast(value: object) { return value; } }", errors: [{ messageId: "overload" }] },
    { filename: core, code: "declare const cast: (value: object) => User;", errors: [{ messageId: "ambient" }] },
    { filename: core, code: "declare function cast(value: object): User;", errors: [{ messageId: "ambient" }] },
    { filename: core, code: "declare class Cast { user: User }", errors: [{ messageId: "ambient" }] },
    { filename: core, code: "declare global { var cast: (value: object) => User; }", errors: [{ messageId: "ambient" }] },
    // The list covers overloads only.
    { filename: resolve(root, listed), code: "declare function cast(value: object): User;", options, errors: [{ messageId: "ambient" }] },
    { filename: resolve(root, listed), code: "const isUser = (value: object): value is User => true;", options, errors: [{ messageId: "predicate" }] },
  ],
});
