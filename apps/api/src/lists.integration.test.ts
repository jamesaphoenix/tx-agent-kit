import { operations } from "@tx-agent-kit/application";
import { makeEdgeClient } from "@tx-agent-kit/application/api";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { createApiFetchHandler } from "./router";

const newEmail = () => `${crypto.randomUUID()}@example.test`;
const administrator = newEmail();
const everyList = {
  ...env,
  ENABLED_MODULES: "admin,automations,campaigns",
  SYSTEM_ADMIN_EMAILS: administrator,
};

const handle = createApiFetchHandler(everyList);
const callApi: typeof globalThis.fetch = (input, init) => handle(new Request(input, init));

const signIn = (email = newEmail()) =>
  Effect.gen(function* () {
    const { actor, organization } = yield* createTenantScenario(everyList, { email });
    const headers = Object.fromEntries(actor.headers);
    const client = yield* makeEdgeClient("http://localhost:3310", { headers, fetch: callApi });
    return { client, headers, tenantId: organization.id };
  });

it("reads a filtered, sorted list to the end and back with the cursors the API returns", async () => {
  const { forwards, backwards } = await run(
    Effect.gen(function* () {
      const { client, tenantId } = yield* signIn();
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

it("reads a list input from the query string and names the parameter it does not accept", async () => {
  const { headers, tenantId } = await run(signIn());
  const list = (query: string, init: RequestInit = { headers }) =>
    callApi(`http://localhost:3310/api/organizations/${tenantId}/features?${query}`, init);

  const accepted = await list("filter.status.in=open&filter.status.in=done&sorts=status:asc,id:desc");
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({
    items: [],
    nextCursor: null,
    prevCursor: null,
    hasMore: false,
    limit: 25,
  });

  for (const [query, reason] of [
    ["limit=0", "limit"],
    ["limit=101", "limit"],
    ["limit=1.5", "limit"],
    ["limit=many", "limit"],
    ["limit=", "limit"],
    ["offset=-1", "offset"],
    ["sortOrder=up", "sortOrder"],
    ["sortBy=password", "sortBy"],
    ["filter.status.eq=missing", "filter.status.eq"],
    ["filter.status.startsWith=open", "filter.status.startsWith"],
    ["filter.password.eq=x", "filter.password.eq"],
    ["filter.constructor.eq=x", "filter.constructor.eq"],
    ["status=open", "status"],
    ["sorts=title", "sorts"],
    ["sorts=password:asc", "sorts"],
    ["cursor=invalid", "Cursor"],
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
  const { client, headers, tenantId } = await run(signIn(administrator));
  const { id } = await run(
    client.feedback.createFeedback({ payload: { title: "Comment on me", description: "" } }),
  );
  for (const { path, input } of operations) {
    if (!("sortBy" in input.fields)) continue;
    const url = path.replace(":tenantId", tenantId).replace(":id", id);
    for (const sortBy of input.fields.sortBy.schema.members[0].literals) {
      const request = `${url}?limit=7&sortBy=${sortBy}`;
      const response = await callApi(`http://localhost:3310${request}`, { headers });
      expect(await response.json(), request).toMatchObject({
        items: expect.any(Array),
        hasMore: expect.any(Boolean),
        limit: 7,
      });
    }
  }
});
