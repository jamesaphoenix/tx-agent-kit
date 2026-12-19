import { describe, expect, it } from "vitest";
import { canonicalJson, stripJsonc } from "./json";

describe("canonicalJson", () => {
  it("sorts nested object keys while preserving array order", () => {
    expect(canonicalJson({ z: [{ b: 2, a: 1 }, null], a: true })).toBe(
      '{"a":true,"z":[{"a":1,"b":2},null]}',
    );
  });

  it("produces the same value for equivalent objects", () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe(
      canonicalJson({ a: 1, b: 2 }),
    );
  });
});

describe("stripJsonc", () => {
  it("strips line comments, block comments, and trailing commas while preserving URLs and escapes inside strings", () => {
    const raw = `{
      // Wrangler top-level config
      "name": "worker",
      "url": "https://example.test/a/*not-a-comment*/b",
      "escaped": "quote \\" // stay",
      "backslash": "trail\\\\",
      /* multi-line
         block comment */
      "list": [1, 2, /* inline */ ],
      "literalComma": ",}",
    }`;
    expect(JSON.parse(stripJsonc(raw))).toEqual({
      name: "worker",
      url: "https://example.test/a/*not-a-comment*/b",
      escaped: 'quote " // stay',
      backslash: "trail\\",
      list: [1, 2],
      literalComma: ",}",
    });
  });
});
