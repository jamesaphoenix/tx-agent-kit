import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { publicRecord } from "./record";

const row = Schema.Struct({
  id: Schema.String,
  plan: Schema.Literals(["free", "paid"]),
  score: Schema.NullOr(Schema.Int),
  passwordHash: Schema.String,
});

describe("publicRecord", () => {
  const Person = publicRecord(row, {
    public: ["id", "plan", "score"],
    private: ["passwordHash"],
  });

  it("leaves private columns out of the record and out of every result", () => {
    expect(Object.keys(Person.fields)).toEqual(["id", "plan", "score"]);
    expect(
      Schema.decodeUnknownSync(Person)({
        id: "1",
        plan: "free",
        score: null,
        passwordHash: "secret",
      }),
    ).toEqual({ id: "1", plan: "free", score: null });
  });

  it("takes types, enums and nullability from the row", () => {
    const decode = Schema.decodeUnknownExit(Person);
    const valid = { id: "1", plan: "paid", score: 3 };
    expect(decode(valid)._tag).toBe("Success");
    expect(decode({ ...valid, plan: "gold" })._tag).toBe("Failure");
    expect(decode({ ...valid, plan: null })._tag).toBe("Failure");
    expect(decode({ ...valid, score: "3" })._tag).toBe("Failure");
  });

  it("does not compile until every column is public or private", () => {
    const missing = publicRecord(
      row,
      // @ts-expect-error nobody decided about passwordHash
      { public: ["id", "plan", "score"], private: [] },
    );
    const both = publicRecord(row, {
      public: ["id", "plan", "score", "passwordHash"],
      // @ts-expect-error passwordHash cannot be both
      private: ["passwordHash"],
    });
    const unknownCol = publicRecord(row, {
      public: ["id", "plan", "score"],
      // @ts-expect-error the table has no such column
      private: ["passwordHash", "password"],
    });
    expect([missing, both, unknownCol]).toHaveLength(3);
  });
});
