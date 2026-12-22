import { describe, expect, it } from "vitest";
import { decodeFloors, filesBelowFloor, weakenedFloors } from "./mutation-floors";

const price = "packages/domains/credits/src/cost.ts";
const access = "packages/application/src/platform/policy.ts";

const mutants = (fileName: string, counts: Readonly<Record<string, number>>) =>
  Object.entries(counts).flatMap(([status, count]) =>
    Array.from({ length: count }, () => ({ fileName, status })),
  );

describe("the percentage of broken rules that tests must catch", () => {
  it("passes a file at its number and names one below it", () => {
    const results = [
      ...mutants(price, { Killed: 18, Timeout: 1, Survived: 1 }),
      ...mutants(access, { Killed: 18, Survived: 1, NoCoverage: 1 }),
    ];
    expect(filesBelowFloor({ [price]: 95, [access]: 95 }, results)).toEqual([
      `${access}: tests catch 90.00% of the changes, below the required 95%`,
    ]);
  });

  it("leaves out changes that were ignored or did not run", () => {
    const results = mutants(price, { Killed: 19, Survived: 1, Ignored: 50, CompileError: 5 });
    expect(filesBelowFloor({ [price]: 95 }, results)).toEqual([]);
  });

  it("fails a file with nothing to change, such as a wrong path", () => {
    expect(filesBelowFloor({ "packages/typo.ts": 95 }, mutants(price, { Killed: 1 }))).toHaveLength(1);
  });
});

describe("what a pull request may not do to the list", () => {
  const base = { [price]: 95, [access]: 90 };
  const stillThere = () => true;

  it("allows a higher number and a new file", () => {
    expect(weakenedFloors(base, { [price]: 100, [access]: 90, "new.ts": 50 }, stillThere)).toEqual([]);
  });

  it("refuses a lower number", () => {
    expect(weakenedFloors(base, { [price]: 94, [access]: 90 }, stillThere)).toEqual([
      `${price}: the required percentage was lowered from 95% to 94%`,
    ]);
  });

  it("refuses to drop a file from the list while the file still exists", () => {
    expect(weakenedFloors(base, { [price]: 95 }, stillThere)).toEqual([
      `${access}: was removed from the list`,
    ]);
    expect(weakenedFloors(base, { [price]: 95 }, (file) => file !== access)).toEqual([]);
  });
});

it("reads only percentages from the list", () => {
  expect(decodeFloors(`{ "${price}": 95 }`)).toEqual({ [price]: 95 });
  expect(() => decodeFloors(`{ "${price}": "95" }`)).toThrow();
  expect(() => decodeFloors(`{ "${price}": 950 }`)).toThrow();
});
