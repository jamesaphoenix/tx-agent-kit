import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/shared/public-shell";

export const LegalPage = Html.component({
  name: "LegalPage",
  props: Schema.Struct({ privacy: Schema.Boolean }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props }) => [
    Head.title(`${props.privacy ? "Privacy" : "Terms"} | ${project.name}`),
  ],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-3xl px-6 py-16").children(
        h.h1
          .class("text-4xl font-semibold tracking-tight")
          .children(h.props.privacy ? "Privacy" : "Terms"),
        h.p
          .class("mt-6 text-muted-foreground")
          .children(
            h.props.privacy
              ? "Your account information is used to provide the service, manage workspace access and send requested notifications."
              : "Use the service responsibly. Organization administrators manage member access and billing.",
          ),
        h.p
          .class("mt-4 text-muted-foreground")
          .children(
            "This starter contains example policy text. The operator must provide their policies and contact details before a public launch.",
          ),
        h.a
          .class("mt-6 block text-primary underline underline-offset-4")
          .attr("href", `mailto:${project.supportEmail}`)
          .children("Contact the operator"),
      ),
    ),
});
