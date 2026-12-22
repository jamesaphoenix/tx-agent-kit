import { describe, expect, it } from "vitest";
import {
  exposed,
  grantAllows,
  canDelegate,
  normalizeGrants,
  scopeFor,
} from "./policy";
const read = {
  id: "read",
  effects: {
    readOnly: true,
    billable: false,
    destructive: false,
    idempotent: true,
  },
};
const write = {
  id: "write",
  effects: {
    readOnly: false,
    billable: false,
    destructive: false,
    idempotent: false,
  },
};
describe("operation grants", () => {
  it("classifies paid reads as writes and preserves explicit operation grants", () => {
    const paid = {
      ...read,
      id: "paid",
      effects: { ...read.effects, billable: true },
    };
    expect(scopeFor(paid)).toBe("api:write");
    expect(grantAllows(["api:read"], paid)).toBe(false);
    expect(grantAllows(["op:paid"], paid)).toBe(true);
    expect(grantAllows(["api:write"], paid)).toBe(true);
  });
  it("live presets include eligible future operations, finite grants cannot delegate presets", () => {
    expect(grantAllows(["api:read"], { ...read, id: "future" })).toBe(true);
    expect(
      canDelegate(["op:read", "op:write"], ["api:read"], [read, write]),
    ).toBe(false);
    expect(canDelegate(["api:read"], ["op:read"], [read, write])).toBe(true);
    expect(canDelegate(["api:read"], ["op:write"], [read, write])).toBe(false);
    expect(canDelegate(["api:write"], ["api:write"], [read, write])).toBe(true);
  });
  it("normalises only known legacy IDs and denies unknown scopes", () => {
    expect(
      normalizeGrants(["read", "op:write", "api:read", "nope"], [read, write]),
    ).toEqual(["op:read", "op:write", "api:read"]);
    expect(grantAllows(["read"], read)).toBe(true);
    expect(grantAllows(["op:other"], read)).toBe(false);
  });
  it("keeps both presets and stores each grant once", () => {
    expect(
      normalizeGrants(["api:write", "api:read", "read", "op:read"], [read, write]),
    ).toEqual(["api:write", "api:read", "op:read"]);
  });
  it("defaults to exposed, honours per-surface exclusions and HTTP dependency", () => {
    expect(exposed({}, "mcp")).toBe(true);
    expect(exposed({ surfaces: { sdk: "Internal client only" } }, "cli")).toBe(
      true,
    );
    expect(exposed({ surfaces: { sdk: "Internal client only" } }, "sdk")).toBe(
      false,
    );
    expect(exposed({ surfaces: { api: "Callback transport" } }, "mcp")).toBe(
      false,
    );
    expect(exposed({ protocol: "health" }, "api")).toBe(true);
    expect(exposed({ protocol: "health" }, "mcp")).toBe(false);
  });
});

describe("creating an API key with another key", () => {
  const catalog = [read, write];

  it("refuses the new key when even one of its grants goes further than the old key", () => {
    expect(canDelegate(["op:read"], ["op:read", "op:write"], catalog)).toBe(false);
    expect(canDelegate(["op:read", "op:write"], ["op:read", "op:write"], catalog)).toBe(true);
  });

  it("passes on a preset only from a key that has that same preset", () => {
    expect(canDelegate(["api:read"], ["api:read"], catalog)).toBe(true);
    expect(canDelegate(["api:write"], ["api:read"], catalog)).toBe(false);
  });

  it("understands an old grant without its op: prefix", () => {
    expect(canDelegate(["api:read"], ["read"], catalog)).toBe(true);
    expect(canDelegate(["api:read"], ["write"], catalog)).toBe(false);
  });

  it("refuses a grant for an operation that does not exist", () => {
    expect(canDelegate(["api:read", "api:write"], ["op:removed"], catalog)).toBe(false);
  });
});
