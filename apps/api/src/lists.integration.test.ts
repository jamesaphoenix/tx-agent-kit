import { operations } from "@tx-agent-kit/application";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { signIn } from "./testing";

it("reads a filtered, sorted list to the end and back with the cursors the API returns", async () => {
  const { forwards, backwards } = await run(
    Effect.gen(function* () {
      const { client, tenantId } = yield* signIn(env);
      const params = { tenantId };
      for (const title of ["d", "Other 1", "a", "f", "Other 2", "c", "g", "e", "b"]) {
        const wanted = title.startsWith("Other") ? title : `Search ${title}`;
        yield* client.features.createFeature({
          params,
          payload: { title: wanted, description: "" },
        });
      }
      const read = (cursor?: string) =>
        client.features.listFeatures({
          params,
          query: {
            limit: 3,
            sortBy: "title",
            sortOrder: "asc",
            filters: { status: { in: ["open"] }, title: { contains: "Search" } },
            includeTotal: true,
            ...(cursor === undefined ? {} : { cursor }),
          },
        });
      type Page = Effect.Success<ReturnType<typeof read>>;

      const follow = (first: Page, cursorOf: (page: Page) => string | null) =>
        Effect.gen(function* () {
          const pages = [first];
          for (let cursor = cursorOf(first); cursor; cursor = cursorOf(pages[pages.length - 1]))
            pages.push(yield* read(cursor));
          return pages;
        });
      const forwards = yield* follow(yield* read(), (page) => page.nextCursor);
      const backwards = yield* follow(forwards[forwards.length - 1], (page) => page.prevCursor);
      return { forwards, backwards };
    }),
  );
  const titles = (pages: typeof forwards) =>
    pages.map((page) => page.items.map((item) => item.title.replace("Search ", "")).join(""));

  expect(titles(forwards)).toEqual(["abc", "def", "g"]);
  expect(titles(backwards)).toEqual(["g", "def", "abc"]);
  expect(forwards.map((page) => page.total)).toEqual([7, 7, 7]);
});

it("answers every page of a list for as many filter values as a request may hold", async () => {
  const pages = await run(
    Effect.gen(function* () {
      const { client, tenantId } = yield* signIn(env);
      const params = { tenantId };
      for (const title of ["a", "b"])
        yield* client.features.createFeature({ params, payload: { title, description: "" } });
      const others = Array.from({ length: 46 }, (_, index) => `other ${index}`);
      const read = (cursor?: string) =>
        client.features.listFeatures({
          params,
          query: {
            limit: 1,
            filters: {
              title: { in: ["a", "b", ...others], contains: "" },
              status: { eq: "open" },
            },
            includeTotal: true,
            ...(cursor === undefined ? {} : { cursor }),
          },
        });
      const first = yield* read();
      return [first, yield* read(first.nextCursor ?? "")];
    }),
  );
  expect(pages).toMatchObject([
    { items: [{ title: "b" }], total: 2 },
    { items: [{ title: "a" }], total: 2 },
  ]);
});

it("reads a list input from the query string and names the parameter it does not accept", async () => {
  const { callApi, headers, tenantId } = await run(signIn(env));
  const list = (query: string, init: RequestInit = { headers }) =>
    callApi(`http://localhost:3310/api/organizations/${tenantId}/features?${query}`, init);

  const accepted = await list("filter.status.in=open&filter.status.in=done&sortBy=status");
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ items: [], nextCursor: null, prevCursor: null });
  expect((await list("filter.status.in=open")).status).toBe(200);

  for (const [query, reason] of [
    ["limit=0", "limit"],
    ["limit=101", "limit"],
    ["limit=1.5", "limit"],
    ["limit=many", "limit"],
    ["limit=", "limit"],
    ["offset=10", "offset"],
    ["sortOrder=up", "sortOrder"],
    ["sortBy=password", "sortBy"],
    ["filter.status.eq=missing", "filter.status.eq"],
    ["filter.status.startsWith=open", "filter.status.startsWith"],
    ["filter.password.eq=x", "filter.password.eq"],
    ["filter.constructor.eq=x", "filter.constructor.eq"],
    ["status=open", "status"],
    ["cursor=invalid", "Cursor"],
    [`filter.status.eq=open&${"filter.title.in=a&".repeat(50)}`, "at most 50 filter values"],
  ]) {
    const response = await list(query);
    expect(response.status, query).toBe(400);
    expect(await response.json(), query).toMatchObject({
      message: expect.stringContaining(reason),
    });
  }

  // A stranger learns nothing about which parameters exist.
  expect((await list("limit=many", {})).status).toBe(401);
});

it("returns the page a caller asked for from every list, by each field it sorts on", async () => {
  const administrator = `${crypto.randomUUID()}@example.test`;
  const everyModule = operations.flatMap((operation) => operation.module ?? []).join(",");
  const { client, callApi, headers, tenantId, workspaceId } = await run(
    signIn({ ...env, ENABLED_MODULES: everyModule, SYSTEM_ADMIN_EMAILS: administrator }, administrator),
  );
  const { id } = await run(
    client.feedback.createFeedback({ payload: { title: "Comment on me", description: "" } }),
  );
  for (const { path, input } of operations) {
    if (!("sortBy" in input.fields)) continue;
    const url = path
      .replace(":tenantId", tenantId)
      .replace(":workspaceId", workspaceId)
      .replace(":id", id);
    for (const sortBy of input.fields.sortBy.schema.members[0].literals) {
      const request = `${url}?includeTotal=true&sortBy=${sortBy}`;
      const response = await callApi(`http://localhost:3310${request}`, { headers });
      expect(await response.json(), request).toMatchObject({
        items: expect.any(Array),
        total: expect.any(Number),
      });
    }
  }
});
