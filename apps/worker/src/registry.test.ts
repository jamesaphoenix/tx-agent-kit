import { expect, it } from "vitest";
import { registeredHandler } from "./registry";
it("only dispatches explicitly registered job kinds", () => {
  expect(registeredHandler("rendering", "smoke")).toBeTypeOf("function");
  expect(registeredHandler("agent-runtime", "smoke")).toBeTypeOf("function");
  for (const kind of ["constructor", "toString", "__proto__", "unregistered"])
    expect(registeredHandler("rendering", kind)).toBeUndefined();
});
