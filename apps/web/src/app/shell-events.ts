import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { AppRoute } from "@/lib/routes";

export const ShellOrgSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
});

const ShellWorkspaceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

export const PageShellProps = Schema.Struct({
  route: AppRoute,
  orgId: Schema.String,
  orgName: Schema.String,
  workspaceId: Schema.optional(Schema.String),
  userName: Schema.String,
  userEmail: Schema.String,
  admin: Schema.Boolean,
  systemAdmin: Schema.optional(Schema.Boolean),
  organizations: Schema.Array(ShellOrgSchema),
  workspaces: Schema.Array(ShellWorkspaceSchema),
  modules: Schema.Array(Schema.String),
  theme: Schema.Literals(["light", "dark"]),
});

export const PageShellEvents = UiSchema.TaggedEnum({
  SelectedOrganization: { orgId: Schema.String },
  SelectedWorkspace: { workspaceId: Schema.String },
  ToggledTheme: {},
  RequestedSignOut: {},
});

export type PageShellEvents = typeof PageShellEvents.Type;

export const PageShellMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedMobileDrawer: {},
  ClosedMobileDrawer: {},
  OpenedPalette: {},
  ClosedPalette: {},
  ToggledPalette: {},
  UpdatedPaletteQuery: { value: Schema.String },
  SelectedNavItem: { itemId: Schema.String },
  SelectedPaletteValue: { value: Schema.String },
  PickedOrganization: { orgId: Schema.String },
  PickedWorkspace: { workspaceId: Schema.String },
  ClickedTheme: {},
  ClickedSignOut: {},
});

export type PageShellMessage = typeof PageShellMessage.Type;

export type PageShellProps = typeof PageShellProps.Type;
