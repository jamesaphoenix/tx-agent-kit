import { run } from "@tx-agent-kit/runtime";
import { expect, it } from "vitest";
import { toListQueryInput } from "./shared";

const def = { sortable: ["createdAt", "name"] as const };

it("maps list parameters onto the query with a default limit", async () => {
  await expect(
    run(
      toListQueryInput(
        { cursor: "next", sortBy: "name", sortOrder: "desc" },
        def,
      ),
    ),
  ).resolves.toEqual({
    limit: 100,
    cursor: "next",
    sortBy: "name",
    sortOrder: "desc",
  });
});

it("rejects a sort field the query does not allow", async () => {
  await expect(
    run(toListQueryInput({ sortBy: "password" }, def)),
  ).rejects.toMatchObject({
    code: "invalid",
    message: 'Field "password" is not sortable',
  });
});
