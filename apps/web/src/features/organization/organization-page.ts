import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import { CommandFormView } from "@/components/shared/command-form";
import { ConfirmAction } from "@/components/shared/confirm-action";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { formatErrorMessage } from "@/lib/errors";
import { AppNavigation } from "@/lib/routes";
import {
  AllMembersQuery,
  DeleteOrganizationCommand,
  OrganizationsQuery,
  TransferOwnershipCommand,
  UpdateOrganizationCommand,
} from "./queries";

const OrgSettingsMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  PickedNewOwner: { memberId: Schema.String },
  SubmittedRename: {},
  ConfirmedTransfer: {},
  ConfirmedDelete: {},
  Succeeded: { text: Schema.String, deleted: Schema.Boolean },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const SettingsOrganizationPage = Html.component({
  name: "SettingsOrganizationPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    owner: Schema.Boolean,
  }),
  model: Schema.Struct({
    nameDraft: Schema.NullOr(Schema.String),
    newOwnerId: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: OrgSettingsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    organizations: { query: OrganizationsQuery, args: () => ({}) },
    members: {
      query: AllMembersQuery,
      args: ({ props }) => (props.owner ? { tenantId: props.tenantId } : undefined),
    },
  },
}).make({
  init: () => ({
    nameDraft: null,
    newOwnerId: "",
    busy: false,
    error: "",
  }),
  head: () => [Head.title("Organization settings")],
  update: ($, message) =>
    OrgSettingsMessage.match(message, {
      UpdatedName: ({ value }) => $.evolve({ nameDraft: value, error: "" }),
      PickedNewOwner: ({ memberId }) => $.evolve({ newOwnerId: memberId }),
      SubmittedRename: () => {
        const current =
          $.queries.organizations._tag === "Success"
            ? ($.queries.organizations.value.find(
                (o) => o.id === $.props.tenantId,
              )?.name ?? "")
            : "";
        const name = ($.model.nameDraft ?? current).trim();
        if (!name) {
          return $.evolve({ error: "Organization name is required." });
        }
        return $.evolve({ busy: true, error: "" }).run(
          UpdateOrganizationCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { name },
          }).pipe(
            Command.match({
              onSuccess: () =>
                OrgSettingsMessage.Succeeded({
                  text: "Organization renamed.",
                  deleted: false,
                }),
              onFailure: (err) =>
                OrgSettingsMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      ConfirmedTransfer: () => {
        if (!$.model.newOwnerId) return $.model;
        return $.evolve({ busy: true, error: "" }).run(
          TransferOwnershipCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { id: $.model.newOwnerId },
          }).pipe(
            Command.match({
              onSuccess: () =>
                OrgSettingsMessage.Succeeded({
                  text: "Ownership transferred.",
                  deleted: false,
                }),
              onFailure: (err) =>
                OrgSettingsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      ConfirmedDelete: () =>
        $.evolve({ busy: true, error: "" }).run(
          DeleteOrganizationCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: () =>
                OrgSettingsMessage.Succeeded({
                  text: "Organization deleted.",
                  deleted: true,
                }),
              onFailure: (err) =>
                OrgSettingsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: ({ text, deleted }) => {
        const step = $.send(
          ToastProvider,
          toast.success({ id: `org-${text}`, title: text }),
        ).evolve({ busy: false, error: "", newOwnerId: "" });
        return deleted
          ? step.run(AppNavigation.Dashboard.replace().pipe(Command.asNoop))
          : step;
      },
      FormFailed: ({ message: error }) => $.evolve({ busy: false, error }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "org-error",
            title: "Organization action failed",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) => {
    const orgName =
      h.queries.organizations._tag === "Success"
        ? (h.queries.organizations.value.find((o) => o.id === h.props.tenantId)
            ?.name ?? "")
        : "";
    const eligibleOwners =
      h.queries.members?._tag === "Success"
        ? h.queries.members.value.filter((m) => m.role !== "owner")
        : [];

    return h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Organization",
        title: "Organization settings",
        description: "Rename your organization, transfer ownership, or delete it.",
      }),
      AdminGate(
        h,
        { allowed: h.props.admin },
        SectionCard(
          h,
          {
            title: "General",
            description: "Update the organization display name.",
          },
          CommandFormView(
            h,
            {
              submitting: model.busy,
              submitLabel: "Save name",
              error: model.error,
              onSubmit: OrgSettingsMessage.SubmittedRename(),
            },
            Field(h, { class: "max-w-md" }).children(
              FieldLabel(h)
                .attr("for", "org-settings-name")
                .children("Organization name"),
              Input(h, {
                props: {
                  value: model.nameDraft ?? orgName,
                  disabled: model.busy,
                },
                onUpdate: ({ value }) =>
                  OrgSettingsMessage.UpdatedName({ value }),
              }).attr("id", "org-settings-name"),
            ),
          ),
        ),
        h.props.owner
          ? SectionCard(
              h,
              {
                title: "Ownership & danger zone",
                description:
                  "Transfer ownership to another member or permanently remove organization access.",
              },
              h.div.class("space-y-5").children(
                h.div.class("flex flex-wrap items-center gap-3").children(
                  NativeSelect(h, {
                    value: model.newOwnerId,
                    class: "min-w-[220px]",
                    onChange: ({ value }) =>
                      OrgSettingsMessage.PickedNewOwner({ memberId: value }),
                  })
                    .attr("aria-label", "New organization owner")
                    .children([
                      NativeSelectOption(h)
                        .key("empty")
                        .attr("value", "")
                        .children("Choose a new owner"),
                      ...eligibleOwners.map((m) =>
                        NativeSelectOption(h)
                          .key(m.id)
                          .attr("value", m.id)
                          .children(m.name),
                      ),
                    ]),
                  ConfirmAction(h, {
                    key: "transfer-owner",
                    props: {
                      label: "Transfer ownership",
                      disabled: !model.newOwnerId || model.busy,
                      description:
                        "The selected member will become the owner. You will become an administrator.",
                    },
                    onEmit: {
                      Confirmed: () => OrgSettingsMessage.ConfirmedTransfer(),
                    },
                  }),
                ),
                h.div
                  .class(
                    "flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5",
                  )
                  .children(
                    h.div.class("space-y-0.5").children(
                      h.p
                        .class("text-sm font-medium")
                        .children("Delete this organization"),
                      h.p
                        .class("text-xs text-muted-foreground")
                        .children(
                          "Members and workspaces will lose access. Financial history is retained.",
                        ),
                    ),
                    ConfirmAction(h, {
                      key: "delete-org",
                      props: {
                        label: "Delete organization",
                        disabled: model.busy,
                        description:
                          "Members and workspaces will lose access. Financial history is retained. Cancel an active subscription first.",
                      },
                      onEmit: {
                        Confirmed: () => OrgSettingsMessage.ConfirmedDelete(),
                      },
                    }),
                  ),
              ),
            )
          : undefined,
      ),
    );
  },
});
