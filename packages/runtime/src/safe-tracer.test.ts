import { Effect, Tracer } from "effect";
import { expect, it } from "vitest";
import { safeTracer } from "./safe-tracer";

it("keeps the address and the headers of a request out of a trace", async () => {
  const span = await Effect.runPromise(
    Effect.currentSpan.pipe(
      Effect.withSpan("http.client", {
        attributes: {
          "http.route": "/api/invitations/:id",
          "url.full": "https://api.example.test/invite?token=private",
          "http.request.header.cookie": "session=private",
        },
      }),
      Effect.provideService(Tracer.Tracer, safeTracer(Tracer.nativeTracer)),
    ),
  );
  expect([...span.attributes]).toEqual([["http.route", "/api/invitations/:id"]]);
});
