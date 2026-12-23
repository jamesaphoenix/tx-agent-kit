import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { ConfirmAction } from "@/components/shared/confirm-action";
import { ListView, QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast, ToastProvider } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EmailQuery } from "@/features/email/queries";
import { formatErrorMessage } from "@/lib/errors";
import {
  AssignWorkspaceMemberCommand,
  CreateInvitationCommand,
  InvitationsQuery,
  MembersQuery,
  RemoveMemberCommand,
  RevokeInvitationCommand,
  UpdateMemberRoleCommand,
  WorkspacesQuery,
} from "./queries";

const MembersMessage = UiSchema.TaggedEnum({
  ChangedPage: { cursor: Schema.String },
  UpdatedInviteEmail: { value: Schema.String },
  UpdatedInviteRole: { value: Schema.Literals(["member", "admin"]) },
  UpdatedInviteWorkspace: { value: Schema.String },
  SubmittedInvite: {},
  ChangedRole: { id: Schema.String, role: Schema.Literals(["member", "admin"]) },
  AssignedWorkspace: { workspaceId: Schema.String, userId: Schema.String },
  ConfirmedRemoveMember: { id: Schema.String },
  ConfirmedRevokeInvite: { id: Schema.String },
  ClickedResendInvite: {
    email: Schema.String,
    role: Schema.Literals(["member", "admin"]),
  },
  Succeeded: { text: Schema.String, resetInvite: Schema.Boolean },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const SettingsMembersPage = Html.component({
  name: "SettingsMembersPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    currentUserId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    cursor: Schema.optional(Schema.String),
    inviteEmail: Schema.String,
    inviteRole: Schema.Literals(["member", "admin"]),
    inviteWorkspaceId: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: MembersMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    members: {
      query: MembersQuery,
      args: ({ props, model }) => ({
        params: { tenantId: props.tenantId },
        query: { cursor: model.cursor },
      }),
    },
    workspaces: {
      query: WorkspacesQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    invitations: {
      query: InvitationsQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
    emailDelivery: {
      query: EmailQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
  },
}).make({
  init: () => ({
    inviteEmail: "",
    inviteRole: "member" as const,
    inviteWorkspaceId: "",
    busy: false,
    error: "",
  }),
  head: () => [Head.title("Members")],
  update: ($, message) =>
    MembersMessage.match(message, {
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
      UpdatedInviteEmail: ({ value }) =>
        $.evolve({ inviteEmail: value, error: "" }),
      UpdatedInviteRole: ({ value }) => $.evolve({ inviteRole: value }),
      UpdatedInviteWorkspace: ({ value }) =>
        $.evolve({ inviteWorkspaceId: value }),
      SubmittedInvite: () => {
        const email = $.model.inviteEmail.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return $.evolve({ error: "Enter a valid email address." });
        }
        return $.evolve({ busy: true, error: "" }).run(
          CreateInvitationCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: {
              email,
              role: $.model.inviteRole,
              ...($.model.inviteWorkspaceId
                ? { workspaceId: $.model.inviteWorkspaceId }
                : {}),
            },
          }).pipe(
            Command.match({
              onSuccess: () =>
                MembersMessage.Succeeded({
                  text: "Invitation created.",
                  resetInvite: true,
                }),
              onFailure: (err) =>
                MembersMessage.FormFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      ChangedRole: ({ id, role }) =>
        $.evolve({ busy: true }).run(
          UpdateMemberRoleCommand.make({
            params: { tenantId: $.props.tenantId, id },
            payload: { role },
          }).pipe(
            Command.match({
              onSuccess: () =>
                MembersMessage.Succeeded({
                  text: "Member role updated.",
                  resetInvite: false,
                }),
              onFailure: (err) =>
                MembersMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      AssignedWorkspace: ({ workspaceId, userId }) => {
        if (!workspaceId) return $.model;
        return $.evolve({ busy: true }).run(
          AssignWorkspaceMemberCommand.make({
            params: { tenantId: $.props.tenantId, id: workspaceId },
            payload: { userId },
          }).pipe(
            Command.match({
              onSuccess: () =>
                MembersMessage.Succeeded({
                  text: "Workspace access granted.",
                  resetInvite: false,
                }),
              onFailure: (err) =>
                MembersMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      ConfirmedRemoveMember: ({ id }) =>
        $.evolve({ busy: true }).run(
          RemoveMemberCommand.make({
            params: { tenantId: $.props.tenantId, id },
          }).pipe(
            Command.match({
              onSuccess: () =>
                MembersMessage.Succeeded({
                  text: "Member removed.",
                  resetInvite: false,
                }),
              onFailure: (err) =>
                MembersMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      ConfirmedRevokeInvite: ({ id }) =>
        $.evolve({ busy: true }).run(
          RevokeInvitationCommand.make({
            params: { tenantId: $.props.tenantId, id },
          }).pipe(
            Command.match({
              onSuccess: () =>
                MembersMessage.Succeeded({
                  text: "Invitation revoked.",
                  resetInvite: false,
                }),
              onFailure: (err) =>
                MembersMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      ClickedResendInvite: ({ email, role }) =>
        $.evolve({ busy: true }).run(
          CreateInvitationCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { email, role, resend: true },
          }).pipe(
            Command.match({
              onSuccess: () =>
                MembersMessage.Succeeded({
                  text: "Invitation updated.",
                  resetInvite: false,
                }),
              onFailure: (err) =>
                MembersMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: ({ text, resetInvite }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `members-${text}`, title: text }),
        ).evolve({
          busy: false,
          error: "",
          ...(resetInvite ? { inviteEmail: "", inviteWorkspaceId: "" } : {}),
        }),
      FormFailed: ({ message: error }) => $.evolve({ busy: false, error }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "members-error",
            title: "Member action failed",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) => {
    const workspaces =
      h.queries.workspaces._tag === "Success" ? h.queries.workspaces.value : [];
    const delivery =
      h.queries.emailDelivery !== undefined &&
      h.queries.emailDelivery._tag === "Success"
        ? h.queries.emailDelivery.value
        : undefined;

    return h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Team",
        title: "Members",
        description: "Manage members, roles and invitations.",
      }),
      SectionCard(
        h,
        {
          title: "Organization members",
          description: "Assign roles and workspace membership.",
        },
        ListView(h, h.queries.members, {
          emptyTitle: "No members found",
          onPage: (cursor) => MembersMessage.ChangedPage({ cursor }),
          render: (rows) =>
            Table(h, { class: "min-w-[640px]" }).children(
              TableHeader(h).children(
                TableRow(h).children(
                  TableHead(h).children("Person"),
                  TableHead(h).children("Role"),
                  TableHead(h).children("Workspace access"),
                  TableHead(h).children("Actions"),
                ),
              ),
              TableBody(h).children(
                rows.map((m) =>
                  TableRow(h)
                    .key(m.id)
                    .children(
                      TableCell(h).children(
                        h.p.class("font-medium").children(m.name),
                        h.p
                          .class("text-xs text-muted-foreground")
                          .children(m.email),
                      ),
                      TableCell(h).children(
                        h.props.admin && m.role !== "owner"
                          ? NativeSelect(h, {
                              size: "sm",
                              class: "min-w-[116px]",
                              value: m.role,
                              onChange: ({ value }) =>
                                MembersMessage.ChangedRole({
                                  id: m.id,
                                  role: value === "admin" ? "admin" : "member",
                                }),
                            })
                              .attr("aria-label", `Role for ${m.email}`)
                              .children(
                                NativeSelectOption(h)
                                  .attr("value", "member")
                                  .children("Member"),
                                NativeSelectOption(h)
                                  .attr("value", "admin")
                                  .children("Admin"),
                              )
                          : Badge(h, {
                              variant: "secondary",
                              class: "capitalize",
                            }).children(m.role),
                      ),
                      TableCell(h).children(
                        h.props.admin && m.role === "member"
                          ? NativeSelect(h, {
                              size: "sm",
                              class: "min-w-[172px]",
                              value: "",
                              onChange: ({ value }) =>
                                MembersMessage.AssignedWorkspace({
                                  workspaceId: value,
                                  userId: m.userId,
                                }),
                            })
                              .attr("aria-label", `Assign workspace for ${m.email}`)
                              .children([
                                NativeSelectOption(h)
                                  .key("placeholder")
                                  .attr("value", "")
                                  .children("Assign workspace"),
                                ...workspaces.map((ws) =>
                                  NativeSelectOption(h)
                                    .key(ws.id)
                                    .attr("value", ws.id)
                                    .children(ws.name),
                                ),
                              ])
                          : m.role === "member"
                            ? "Assigned workspaces"
                            : "All workspaces",
                      ),
                      TableCell(h).children(
                        h.props.admin &&
                          m.role !== "owner" &&
                          m.userId !== h.props.currentUserId
                          ? ConfirmAction(h, {
                              key: `remove-mem-${m.id}`,
                              props: {
                                label: "Remove member",
                                size: "xs",
                                description:
                                  "This person will lose organization access.",
                              },
                              onEmit: {
                                Confirmed: () =>
                                  MembersMessage.ConfirmedRemoveMember({
                                    id: m.id,
                                  }),
                              },
                            })
                          : h.span
                              .class("text-xs text-muted-foreground")
                              .children(
                                m.role === "owner"
                                  ? "Owner"
                                  : m.userId === h.props.currentUserId
                                    ? "You"
                                    : "-",
                              ),
                      ),
                    ),
                ),
              ),
            ),
        }),
      ),
      h.props.admin
        ? SectionCard(
            h,
            {
              title: "Invite a member",
              description:
                delivery?.message ??
                "Send an invitation to join this organization.",
            },
            CommandFormView(
              h,
              {
                submitting: model.busy,
                submitLabel: "Invite member",
                submittingLabel: "Creating invitation...",
                error: model.error,
                onSubmit: MembersMessage.SubmittedInvite(),
              },
              h.div.class("grid gap-4 sm:grid-cols-3").children(
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "invite-email")
                    .children("Email address"),
                  Input(h, {
                    props: { value: model.inviteEmail, disabled: model.busy },
                    onUpdate: ({ value }) =>
                      MembersMessage.UpdatedInviteEmail({ value }),
                  }).attrs({
                    id: "invite-email",
                    type: "email",
                    placeholder: "teammate@example.com",
                  }),
                ),
                Field(h).children(
                  FieldLabel(h).attr("for", "invite-role").children("Role"),
                  NativeSelect(h, {
                    value: model.inviteRole,
                    class: "w-full",
                    onChange: ({ value }) =>
                      MembersMessage.UpdatedInviteRole({
                        value: value === "admin" ? "admin" : "member",
                      }),
                  })
                    .attrs({ id: "invite-role", "aria-label": "Invitation role" })
                    .children(
                      NativeSelectOption(h)
                        .attr("value", "member")
                        .children("Member"),
                      NativeSelectOption(h)
                        .attr("value", "admin")
                        .children("Admin"),
                    ),
                ),
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "invite-workspace")
                    .children("Workspace"),
                  NativeSelect(h, {
                    value: model.inviteWorkspaceId,
                    class: "w-full",
                    onChange: ({ value }) =>
                      MembersMessage.UpdatedInviteWorkspace({ value }),
                  })
                    .attrs({
                      id: "invite-workspace",
                      "aria-label": "Invitation workspace",
                    })
                    .children([
                      NativeSelectOption(h)
                        .key("none")
                        .attr("value", "")
                        .children("No workspace assignment"),
                      ...workspaces.map((ws) =>
                        NativeSelectOption(h)
                          .key(ws.id)
                          .attr("value", ws.id)
                          .children(ws.name),
                      ),
                    ]),
                ),
              ),
            ),
          )
        : undefined,
      h.props.admin && h.queries.invitations !== undefined
        ? SectionCard(
            h,
            { title: "Pending invitations" },
            QueryView(h, h.queries.invitations, {
              isEmpty: (rows) => rows.length === 0,
              emptyTitle: "No pending invitations",
              render: (rows) =>
                h.ul.class("divide-y divide-border").children(
                  rows.map((inv) =>
                    h.li
                      .key(inv.id)
                      .class(
                        "flex flex-wrap items-center justify-between gap-3 py-3",
                      )
                      .children(
                        h.div.children(
                          h.span.class("text-sm font-medium").children(inv.email),
                          h.span
                            .class("ml-2 text-xs text-muted-foreground")
                            .children(
                              inv.status === "pending"
                                ? "Pending acceptance"
                                : inv.status,
                            ),
                        ),
                        inv.status === "pending"
                          ? h.div.class("flex items-center gap-2").children(
                              Button(h, {
                                size: "xs",
                                variant: "secondary",
                                props: {
                                  disabled:
                                    model.busy ||
                                    delivery?.mode === "unconfigured",
                                },
                                onPress: MembersMessage.ClickedResendInvite({
                                  email: inv.email,
                                  role:
                                    inv.role === "admin" ? "admin" : "member",
                                }),
                              }).children(
                                delivery?.mode === "preview"
                                  ? "Refresh invitation"
                                  : "Resend",
                              ),
                              ConfirmAction(h, {
                                key: `revoke-inv-${inv.id}`,
                                props: {
                                  label: "Revoke invitation",
                                  size: "xs",
                                  description:
                                    "This invitation will no longer grant access.",
                                },
                                onEmit: {
                                  Confirmed: () =>
                                    MembersMessage.ConfirmedRevokeInvite({
                                      id: inv.id,
                                    }),
                                },
                              }),
                            )
                          : undefined,
                      ),
                  ),
                ),
            }),
          )
        : undefined,
    );
  },
});
