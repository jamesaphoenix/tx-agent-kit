import { ControlDatabase, connect } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { FEEDBACK_HUB_SOURCES, type FeedbackTriageUpdateRequest } from "./api";
import { FeedbackHubService } from "./hub";

const layer = FeedbackHubService.Live.pipe(
  Layer.provide(Layer.succeed(ControlDatabase, { client: connect(env.CONTROL_DB) })),
);
const hub = <A, E>(call: (s: typeof FeedbackHubService.Service) => Effect.Effect<A, E>) =>
  Effect.runPromise(FeedbackHubService.use(call).pipe(Effect.provide(layer)));

it("counts and pages every report, with the name of who sent it", async () => {
  const route = `/${crypto.randomUUID()}`;
  const people = Array.from({ length: 510 }, () => crypto.randomUUID());
  const now = Date.now();
  await env.CONTROL_DB.batch(
    people.flatMap((id) => [
      env.CONTROL_DB.prepare(
        `INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)`,
      ).bind(id, `Person ${id}`, `${id}@example.test`),
      env.CONTROL_DB.prepare(
        "INSERT INTO feedback_reports (id, user_id, category, message, route, created_at, updated_at) VALUES (?, ?, 'bug', ?, ?, ?, ?)",
      ).bind(id, id, `Broken at ${route}`, route, now, now),
    ]),
  );

  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await hub((s) =>
      s.listItems({
        app: "test",
        q: route,
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      }),
    );
    expect(page.totalMatching).toBe(people.length);
    for (const item of page.items) {
      expect(item.actorName).toBe(`Person ${item.id}`);
      seen.push(item.id);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  expect(seen.sort()).toEqual(people.sort());
});

it("does not start over for a cursor that it cannot read", async () => {
  await expect(
    hub((s) => s.listItems({ app: "test", cursor: "broken" })),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("keeps the status that an item shows when only a note is added", async () => {
  const id = crypto.randomUUID();
  const title = `Dark mode ${id}`;
  await env.CONTROL_DB.prepare(
    "INSERT INTO feedback_requests (id, user_id, title, status, created_at) VALUES (?, ?, ?, 'done', ?)",
  )
    .bind(id, id, title, Date.now())
    .run();
  const shown = async () =>
    (await hub((s) => s.listItems({ app: "test", q: title }))).items;
  const triage = (patch: FeedbackTriageUpdateRequest) =>
    hub((s) =>
      s.updateTriage({ source: "feature_request", id, patch, updatedBy: null }),
    );
  expect(await shown()).toMatchObject([{ id, status: "resolved" }]);

  await triage({ triageNote: "Shipped" });
  expect(await shown()).toMatchObject([
    { id, status: "resolved", triageNote: "Shipped" },
  ]);
  await triage({ status: "ignored" });
  await triage({ triageNote: "Not now" });
  expect(await shown()).toMatchObject([
    { id, status: "ignored", triageNote: "Not now" },
  ]);
});

it.each(FEEDBACK_HUB_SOURCES)(
  "refuses to triage a %s that does not exist",
  async (source) => {
    const id = crypto.randomUUID();
    await expect(
      hub((s) =>
        s.updateTriage({
          source,
          id,
          patch: { status: "resolved" },
          updatedBy: null,
        }),
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  },
);

it("ranks by every rating", async () => {
  const target = crypto.randomUUID();
  const now = Date.now();
  await env.CONTROL_DB.prepare(
    "INSERT INTO feedback_ratings (id, surface, target_key, user_id, rating, created_at, updated_at) SELECT ? || n, 'test', ?, 'person-' || n, 5, ?, ? FROM generate_series(1, 5001) AS n",
  )
    .bind(target, target, now, now)
    .run();

  const { items } = await hub((s) => s.getRankings({ app: "test" }));
  expect(items.find((item) => item.key === `test:${target}`)?.votes).toBe(5001);
});
