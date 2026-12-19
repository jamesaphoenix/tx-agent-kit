import { expect, it } from "vitest";
import { groupShardConnections } from "./connections";
it("deduplicates physical tenant databases while retaining directory binding aliases", () => {
  const groups = groupShardConnections({
    "shard-0": "postgres://first:fixture@localhost/tenant",
    "shard-1": "postgres://first:fixture@localhost:5432/tenant",
    "shard-2": "postgres://first:fixture@localhost/another",
  });
  expect(groups).toHaveLength(2);
  expect(groups[0].databaseIds).toEqual(["shard-0", "shard-1"]);
  expect(groups[1].databaseIds).toEqual(["shard-2"]);
});

it("does not merge connections with different roles or schema options", () => {
  expect(
    groupShardConnections({
      a: "postgres://first:fixture@localhost/tenant",
      b: "postgres://second:fixture@localhost/tenant",
      c: "postgres://first:fixture@localhost/tenant?options=-csearch_path%3Dother",
    }),
  ).toHaveLength(3);
});
