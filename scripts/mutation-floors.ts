import { Schema } from "effect";

/** The files of mutation.floors.json, each with the percentage of its changes that tests must catch. */
const FloorsSchema = Schema.Record(
  Schema.String,
  Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
);
export type Floors = typeof FloorsSchema.Type;

export const decodeFloors = Schema.decodeSync(Schema.fromJsonString(FloorsSchema));

/** Files whose tests let too many changes through. A file with nothing to change counts as 0%. */
export const filesBelowFloor = (
  floors: Floors,
  mutants: readonly { readonly fileName: string; readonly status: string }[],
): string[] =>
  Object.entries(floors).flatMap(([file, floor]) => {
    const count = (...statuses: readonly string[]) =>
      mutants.filter((mutant) => mutant.fileName === file && statuses.includes(mutant.status)).length;
    const caught = count("Killed", "Timeout");
    const total = caught + count("Survived", "NoCoverage");
    const score = total === 0 ? 0 : (100 * caught) / total;
    return score < floor
      ? [`${file}: tests catch ${score.toFixed(2)}% of the changes, below the required ${floor}%`]
      : [];
  });

/** What a pull request may not do to the list: lower a number, or drop a file that still exists. */
export const weakenedFloors = (
  base: Floors,
  head: Floors,
  exists: (file: string) => boolean,
): string[] =>
  Object.entries(base).flatMap(([file, floor]) => {
    if (!Object.hasOwn(head, file)) return exists(file) ? [`${file}: was removed from the list`] : [];
    return head[file] < floor
      ? [`${file}: the required percentage was lowered from ${floor}% to ${head[file]}%`]
      : [];
  });
