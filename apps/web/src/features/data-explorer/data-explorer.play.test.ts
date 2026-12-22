// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest";
import { operationCatalog } from "@tx-agent-kit/application/api";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { DataPage } from "./data-page";

describe("Data explorer", () => {
  it.effect("DataPage shows every operation and every capability", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/data",
        edge: {
          capabilities: operationCatalog.map(({ id, command, method, path, access, effects }) => ({
            id,
            command,
            method,
            path,
            access,
            effects,
            status: "allowed" as const,
            surfaces: ["api" as const],
          })),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(DataPage, { tenantId: "org-1" });
        yield* play
          .expect(Locator.tag("tr").pipe(Locator.inside(Locator.tag("tbody"))))
          .toHaveCount(operationCatalog.length);
        yield* play.expect(Locator.text("allowed")).toHaveCount(operationCatalog.length);
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "DataPage (ResourceExplorer) searches operationCatalog and inspects operation details",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: "/data" });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(DataPage, {
            tenantId: "org-1",
          });

          yield* play
            .expect(
              HtmlLocator.role("heading", { name: "Data & Operation Catalog" }),
            )
            .toExist();

          yield* play.type(
            HtmlLocator.role("searchbox", { name: "Search operations" }),
            "features",
          );
          yield* play.click(
            Locator.text("features list").pipe(Locator.inside(Locator.tag("tbody"))),
          );
          yield* play
            .expect(Locator.text("Operation detail: listFeatures"))
            .toExist();
          yield* play
            .expect(Locator.text("pnpm cli features list"))
            .toExist();
        }).pipe(env.provide);
      }),
  );
});
