import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { ConfirmAction } from "@/components/shared/confirm-action";
import { QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { formatErrorMessage } from "@/lib/errors";
import {
  CreateWorkspaceCommand,
  DeleteWorkspaceCommand,
  UpdateWorkspaceCommand,
  WorkspacesQuery,
} from "./queries";

const WorkspacesMessage = UiSchema.TaggedEnum({
  UpdatedNewName: { value: Schema.String },
  SubmittedCreate: {},
  StartedRename: { id: Schema.String, currentName: Schema.String },
  UpdatedRenameValue: { value: Schema.String },
  SubmittedRename: { id: Schema.String },
  ConfirmedDelete: { id: Schema.String },
  Succeeded: { text: Schema.String },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const SettingsWorkspacesPage = Html.component({
  name: "SettingsWorkspacesPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    newName: Schema.String,
    editingId: Schema.NullOr(Schema.String),
    renameValue: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: WorkspacesMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    workspaces: {
      query: WorkspacesQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
  },
}).make({
  init: () => ({
    newName: "",
    editingId: null,
    renameValue: "",
    busy: false,
    error: "",
  }),
  head: () => [Head.title("Workspaces")],
  update: ($, message) =>
    WorkspacesMessage.match(message, {
      UpdatedNewName: ({ value }) => $.evolve({ newName: value, error: "" }),
      SubmittedCreate: () => {
        const name = $.model.newName.trim();
        if (!name) return $.evolve({ error: "Workspace name is required." });
        return $.evolve({ busy: true, error: "" }).run(
          CreateWorkspaceCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { name },
          }).pipe(
            Command.match({
              onSuccess: () =>
                WorkspacesMessage.Succeeded({ text: "Workspace created." }),
              onFailure: (err) =>
                WorkspacesMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      StartedRename: ({ id, currentName }) =>
        $.evolve({ editingId: id, renameValue: currentName }),
      UpdatedRenameValue: ({ value }) => $.evolve({ renameValue: value }),
      SubmittedRename: ({ id }) => {
        const name = $.model.renameValue.trim();
        return $.evolve({ busy: true }).run(
          UpdateWorkspaceCommand.make({
            params: { tenantId: $.props.tenantId, id },
            payload: { name },
          }).pipe(
            Command.match({
              onSuccess: () =>
                WorkspacesMessage.Succeeded({ text: "Workspace renamed." }),
              onFailure: (err) =>
                WorkspacesMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      ConfirmedDelete: ({ id }) =>
        $.evolve({ busy: true }).run(
          DeleteWorkspaceCommand.make({
            params: { tenantId: $.props.tenantId, id },
          }).pipe(
            Command.match({
              onSuccess: () =>
                WorkspacesMessage.Succeeded({ text: "Workspace deleted." }),
              onFailure: (err) =>
                WorkspacesMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: ({ text }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `ws-${text}`, title: text }),
        ).evolve({
          busy: false,
          error: "",
          newName: "",
          editingId: null,
          renameValue: "",
        }),
      FormFailed: ({ message: error }) => $.evolve({ busy: false, error }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "ws-error",
            title: "Workspace action failed",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) =>
    h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Workspaces",
        title: "Workspaces",
        description: "Manage workspaces and team separation inside your organization.",
      }),
      h.props.admin
        ? SectionCard(
            h,
            {
              title: "Create workspace",
              description: "Add a new workspace for a team or product line.",
            },
            CommandFormView(
              h,
              {
                submitting: model.busy,
                submitLabel: "Create workspace",
                submittingLabel: "Creating...",
                error: model.error,
                onSubmit: WorkspacesMessage.SubmittedCreate(),
              },
              Field(h, { class: "max-w-md" }).children(
                FieldLabel(h)
                  .attr("for", "new-workspace-name")
                  .children("New workspace name"),
                Input(h, {
                  props: { value: model.newName, disabled: model.busy },
                  onUpdate: ({ value }) =>
                    WorkspacesMessage.UpdatedNewName({ value }),
                }).attrs({
                  id: "new-workspace-name",
                  placeholder: "Workspace name",
                }),
              ),
            ),
          )
        : undefined,
      SectionCard(
        h,
        { title: "All workspaces" },
        QueryView(h, h.queries.workspaces, {
          isEmpty: (rows) => rows.length === 0,
          emptyTitle: "No workspaces yet",
          emptyDescription: "No workspaces are assigned to you.",
          render: (rows) =>
            h.div.class("space-y-3").children(
              rows.map((ws) =>
                Card(h, { class: "gap-3 p-4" })
                  .key(ws.id)
                  .children(
                    h.div
                      .class("flex flex-wrap items-center justify-between gap-3")
                      .children(
                        h.span.class("text-sm font-medium").children(ws.name),
                        h.props.admin
                          ? h.div.class("flex items-center gap-2").children(
                              Button(h, {
                                size: "sm",
                                variant: "secondary",
                                onPress: WorkspacesMessage.StartedRename({
                                  id: ws.id,
                                  currentName: ws.name,
                                }),
                              }).children("Rename"),
                              ConfirmAction(h, {
                                key: `del-ws-${ws.id}`,
                                props: {
                                  label: "Delete workspace",
                                  description:
                                    "Workspace membership will be removed. Organization credit history is retained.",
                                },
                                onEmit: {
                                  Confirmed: () =>
                                    WorkspacesMessage.ConfirmedDelete({
                                      id: ws.id,
                                    }),
                                },
                              }),
                            )
                          : undefined,
                      ),
                    model.editingId === ws.id
                      ? h.form
                          .class("flex flex-wrap items-center gap-2")
                          .on(
                            "submit",
                            WorkspacesMessage.SubmittedRename({ id: ws.id }),
                          )
                          .children(
                            Input(h, {
                              props: {
                                value: model.renameValue,
                                disabled: model.busy,
                              },
                              onUpdate: ({ value }) =>
                                WorkspacesMessage.UpdatedRenameValue({ value }),
                              class: "max-w-xs",
                            }).attrs({
                              "aria-label": "Rename workspace",
                              required: "",
                            }),
                            Button(h, {
                              size: "sm",
                              props: { disabled: model.busy, type: "submit" },
                            })
                              .children("Save"),
                          )
                      : undefined,
                  ),
              ),
            ),
        }),
      ),
    ),
});
