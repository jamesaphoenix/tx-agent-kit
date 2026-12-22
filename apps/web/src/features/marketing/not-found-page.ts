import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/shared/public-shell";
import { AppRoute } from "@/lib/routes";

export const NotFoundPage = Html.component({
  name: "NotFoundPage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`Page not found | ${project.name}`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-6xl px-6 py-16 space-y-4").children(
        h.h1.class("text-3xl font-semibold").children("Page not found"),
        h.a
          .class("text-sm text-primary underline underline-offset-4")
          .attr("href", AppRoute.Home.href())
          .children("Back home"),
      ),
    ),
});
