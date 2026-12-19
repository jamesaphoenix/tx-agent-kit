import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { ResourceExplorer } from "@/components/app/resource-explorer";

export const DataPage = Html.component({
  name: "DataPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    group: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Data & Resource Explorer")],
  view: (h) =>
    ResourceExplorer(h, {
      key: `explorer-${h.props.tenantId}`,
      props: {
        tenantId: h.props.tenantId,
        initialGroup: h.props.group,
        initialQuery: h.props.query,
      },
    }),
});
