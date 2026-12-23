import { Effect, Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Icon } from "@/lib/icon";
import { CheckIcon, CopyIcon } from "@/lib/icons";

const CliMcpMessage = UiSchema.TaggedEnum({
  ClickedCopy: { text: Schema.String },
  Copied: {},
  CopyFailed: {},
});

const CopySnippetCommand = Command.make(
  "settings/CopySnippet",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
      Effect.as(CliMcpMessage.Copied()),
      Effect.catchCause((cause) =>
        Effect.logWarning("The browser did not copy the text", cause).pipe(
          Effect.as(CliMcpMessage.CopyFailed()),
        ),
      ),
    ),
);

export const SettingsCliMcpPage = Html.component({
  name: "SettingsCliMcpPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    mcp: Schema.Boolean,
  }),
  model: Schema.Struct({
    copied: Schema.Boolean,
  }),
  message: CliMcpMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
}).make({
  init: () => ({ copied: false }),
  update: ($, message) =>
    CliMcpMessage.match(message, {
      ClickedCopy: ({ text }) => $.run(CopySnippetCommand.make({ text })),
      Copied: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "snippet-copied",
            title: "Copied to clipboard.",
          }),
        ).evolve({ copied: true }),
      CopyFailed: () =>
        $.send(
          ToastProvider,
          toast.error({
            id: "snippet-copied",
            title: "Your browser did not copy the text",
            description: "Select it and copy it yourself.",
          }),
        ).evolve({ copied: false }),
    }),
  head: ({ props }) => [
    Head.title(props.mcp ? "MCP connection" : "Command line"),
  ],
  view: (h, model) => {
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://example.com";
    const snippet = h.props.mcp
      ? JSON.stringify(
          {
            url: `${origin}/mcp`,
            authentication: "OAuth or scoped organization API key",
          },
          null,
          2,
        )
      : `pnpm cli org list\npnpm cli workspace create --name "Feature prototype"\npnpm cli credits balance\npnpm cli api list\n\n# Remote access\npnpm cli auth login --profile staging --url https://staging.example.com\npnpm cli credits balance --profile staging --org ${h.props.tenantId}`;

    return h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Developer tools",
        title: h.props.mcp ? "MCP connection" : "Command line",
        description: h.props.mcp
          ? "Connect AI coding assistants and MCP clients to your organization's capabilities."
          : "Run organization, workspace, and billing commands directly from your terminal.",
      }),
      SectionCard(
        h,
        {
          title: h.props.mcp ? "MCP endpoint configuration" : "CLI usage",
          action: Button(h, {
            size: "xs",
            variant: "outline",
            onPress: CliMcpMessage.ClickedCopy({ text: snippet }),
          }).children(
            Icon(h, model.copied ? CheckIcon : CopyIcon, { class: "size-3.5" }),
            model.copied ? "Copied" : "Copy",
          ),
        },
        h.pre
          .class(
            "overflow-x-auto rounded-lg border border-border bg-muted/60 p-4 font-mono text-xs leading-relaxed",
          )
          .children(snippet),
        h.p
          .class("mt-4 text-sm text-muted-foreground")
          .children(
            h.props.mcp
              ? "Point Claude Code, Codex, or any MCP-compatible client at this endpoint with OAuth or a scoped organization API key."
              : "Local commands run directly against your Git worktree's data without requiring a running dev server. Add --profile to target a remote deployment.",
          ),
      ),
    );
  },
});
