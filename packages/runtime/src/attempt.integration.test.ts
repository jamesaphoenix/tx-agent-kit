import { sql } from "drizzle-orm";
import { Effect, Tracer } from "effect";
import { expect, it } from "vitest";
import { attempt, connect, run } from "./index";
import { env } from "./testing";

it("puts the SQL of a query on its span, with a placeholder for each value", async () => {
  const spans: Tracer.Span[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const email = "ada@example.test";
  const query = connect(env.SHARD_0)
    .select({ email: sql<string>`${email}` })
    .from(sql`(SELECT 1) AS one`);

  const rows = await run(
    attempt(() => query).pipe(Effect.provideService(Tracer.Tracer, tracer)),
  );

  expect(rows).toEqual([{ email }]);
  expect(spans.map(({ attributes }) => attributes.get("db.query.text"))).toEqual([
    expect.stringMatching(/^select (\$1|\?) from \(SELECT 1\) AS one$/),
  ]);
});
