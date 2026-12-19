import { Data, Effect, Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/app/command-form";
import { ConfirmAction } from "@/components/app/confirm-action";
import { AdminGate } from "@/components/app/page-shell";
import { QueryView } from "@/components/app/query-view";
import { PageHeader, SectionCard } from "@/components/app/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { CheckIcon, CopyIcon } from "@/lib/icons";
import {
  ApiKeysQuery,
  CreateApiKeyCommand,
  RevokeApiKeyCommand,
} from "@/queries";

const ApiKeysMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  UpdatedAccess: { value: Schema.Literals(["read", "read-write", "custom"]) },
  UpdatedOperations: { value: Schema.String },
  SubmittedCreate: {},
  CreatedKey: { key: Schema.String },
  DismissedSecret: {},
  ConfirmedRevoke: { id: Schema.String },
  RevokedKey: {},
  Failed: { message: Schema.String },
});

export const SettingsApiKeysPage = Html.component({
  name: "SettingsApiKeysPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    name: Schema.String,
    access: Schema.Literals(["read", "read-write", "custom"]),
    operations: Schema.String,
    createdSecret: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: ApiKeysMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    keys: {
      query: ApiKeysQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
  },
}).make({
  init: () => ({
    name: "",
    access: "read" as const,
    operations: "",
    createdSecret: "",
    busy: false,
    error: "",
  }),
  head: () => [Head.title("API keys")],
  update: ($, message) =>
    ApiKeysMessage.match(message, {
      UpdatedName: ({ value }) => $.evolve({ name: value, error: "" }),
      UpdatedAccess: ({ value }) => $.evolve({ access: value, error: "" }),
      UpdatedOperations: ({ value }) =>
        $.evolve({ operations: value, error: "" }),
      SubmittedCreate: () => {
        const name = $.model.name.trim();
        if (!name) {
          return $.evolve({ error: "Key name is required." });
        }
        const operations =
          $.model.access === "custom"
            ? $.model.operations
                .split(/[\s,]+/)
                .map((s) => s.trim())
                .filter(Boolean)
            : $.model.access === "read-write"
              ? ["api:read", "api:write"]
              : ["api:read"];
        if (operations.length === 0) {
          return $.evolve({
            error: "Specify at least one operation scope for custom keys.",
          });
        }
        return $.evolve({ busy: true, error: "" }).run(
          CreateApiKeyCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: {
              name,
              expiresIn: 2592000,
              operations,
            },
          }).pipe(
            Command.match({
              onSuccess: (res) => ApiKeysMessage.CreatedKey({ key: res.key }),
              onFailure: (err) =>
                ApiKeysMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      CreatedKey: ({ key }) =>
        $.send(
          ToastProvider,
          toast.success({ id: "api-key-created", title: "API key created." }),
        ).evolve({
          busy: false,
          error: "",
          name: "",
          operations: "",
          createdSecret: key,
        }),
      DismissedSecret: () => $.evolve({ createdSecret: "" }),
      ConfirmedRevoke: ({ id }) =>
        $.evolve({ busy: true }).run(
          RevokeApiKeyCommand.make({
            params: { tenantId: $.props.tenantId, id },
          }).pipe(
            Command.match({
              onSuccess: () => ApiKeysMessage.RevokedKey(),
              onFailure: (err) =>
                ApiKeysMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      RevokedKey: () =>
        $.send(
          ToastProvider,
          toast.success({ id: "api-key-revoked", title: "API key revoked." }),
        ).evolve({ busy: false }),
      Failed: ({ message: error }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "api-key-error",
            title: "API key error",
            description: error,
          }),
        ).evolve({ busy: false, error }),
    }),
  view: (h, model) =>
    h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Integrations",
        title: "API keys",
        description:
          "Keys are scoped to this organization. Copy a new key immediately; it is shown only once.",
      }),
      AdminGate(
        h,
        { allowed: h.props.admin },
        SectionCard(
          h,
          {
            title: "Create an API key",
            description:
              "Choose read/write presets or fixed operation scopes. Every key follows your organization role.",
          },
          CommandFormView(
            h,
            {
              submitting: model.busy,
              submitLabel: "Create key",
              submittingLabel: "Creating...",
              error: model.error,
              onSubmit: ApiKeysMessage.SubmittedCreate(),
            },
            h.div.class("grid max-w-2xl gap-4 sm:grid-cols-2").children(
              Field(h).children(
                FieldLabel(h).attr("for", "api-key-name").children("Key name"),
                Input(h, {
                  props: { value: model.name, disabled: model.busy },
                  onUpdate: ({ value }) => ApiKeysMessage.UpdatedName({ value }),
                }).attrs({
                  id: "api-key-name",
                  placeholder: "e.g. CLI integration",
                }),
              ),
              Field(h).children(
                FieldLabel(h).attr("for", "api-key-access").children("Access"),
                NativeSelect(h, {
                  value: model.access,
                  class: "w-full",
                  onChange: ({ value }) =>
                    ApiKeysMessage.UpdatedAccess({
                      value:
                        value === "read-write" || value === "custom"
                          ? value
                          : "read",
                    }),
                })
                  .attrs({ id: "api-key-access", "aria-label": "Key access" })
                  .children(
                    NativeSelectOption(h)
                      .attr("value", "read")
                      .children("Read operations"),
                    NativeSelectOption(h)
                      .attr("value", "read-write")
                      .children("Read and write operations"),
                    NativeSelectOption(h)
                      .attr("value", "custom")
                      .children("Fixed operation scopes"),
                  ),
              ),
            ),
            model.access === "custom"
              ? Field(h, { class: "max-w-2xl" }).children(
                  FieldLabel(h)
                    .attr("for", "api-key-scopes")
                    .children("Fixed operation scopes"),
                  Input(h, {
                    props: { value: model.operations, disabled: model.busy },
                    onUpdate: ({ value }) =>
                      ApiKeysMessage.UpdatedOperations({ value }),
                  }).attrs({
                    id: "api-key-scopes",
                    placeholder: "op:getCreditAccount, op:listWorkspaces",
                  }),
                )
              : undefined,
          ),
        ),
        model.createdSecret
          ? Card(h, { class: "gap-3 p-5 border-primary/40" }).children(
              h.p
                .class("text-xs font-medium text-muted-foreground")
                .children("New API key (shown once)"),
              h.code
                .class("break-all rounded bg-muted px-3 py-2 font-mono text-xs")
                .children(model.createdSecret),
              h.div.class("flex gap-2").children(
                Button(h, {
                  size: "sm",
                  variant: "ghost",
                  onPress: ApiKeysMessage.DismissedSecret(),
                }).children("Dismiss"),
              ),
            )
          : undefined,
        h.queries.keys !== undefined
          ? SectionCard(
              h,
              { title: "Your API keys" },
              QueryView(h, h.queries.keys, {
                isEmpty: (rows) => rows.length === 0,
                emptyTitle: "No API keys yet",
                emptyDescription:
                  "Create a key to connect your first integration.",
                render: (rows) =>
                  h.ul.class("divide-y divide-border").children(
                    rows.map((k) =>
                      h.li
                        .key(k.id)
                        .class(
                          "flex flex-wrap items-center justify-between gap-3 py-3",
                        )
                        .children(
                          h.div.class("flex items-center gap-2").children(
                            h.span
                              .class("text-sm font-medium")
                              .children(k.name ?? "API key"),
                            Badge(h, { variant: "secondary" }).children(
                              k.enabled ? "Enabled" : "Disabled",
                            ),
                          ),
                          ConfirmAction(h, {
                            key: `revoke-key-${k.id}`,
                            props: {
                              label: "Revoke key",
                              description:
                                "Clients using this key will lose access immediately.",
                            },
                            onEmit: {
                              Confirmed: () =>
                                ApiKeysMessage.ConfirmedRevoke({ id: k.id }),
                            },
                          }),
                        ),
                    ),
                  ),
              }),
            )
          : undefined,
      ),
    ),
});

const CliMcpMessage = UiSchema.TaggedEnum({
  ClickedCopy: { text: Schema.String },
  Copied: {},
  CopyFailed: {},
});

class ClipboardUnavailableError extends Data.TaggedError(
  "ClipboardUnavailableError",
) {}

const CopySnippetCommand = Command.make(
  "settings/CopySnippet",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.tryPromise({
      try: async () => {
        if (typeof navigator !== "undefined" && navigator.clipboard) {
          await navigator.clipboard.writeText(text);
        }
      },
      catch: () => new ClipboardUnavailableError(),
    }).pipe(
      Effect.match({
        onSuccess: () => CliMcpMessage.Copied(),
        onFailure: () => CliMcpMessage.CopyFailed(),
      }),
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
      CopyFailed: () => $.evolve({ copied: false }),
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
