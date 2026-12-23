import { describe, expect, it } from "vitest";
import type { OperationContract } from "./contract";
import {
  enabledModules,
  evaluateOperationAccess,
  type AuthorizationSnapshot,
} from "./operation-access";

const listThings: OperationContract = {
  id: "listThings",
  group: "things",
  command: "things list",
  method: "GET",
  path: "/api/organizations/:tenantId/things",
  access: "member",
  effects: { readOnly: true, billable: false, destructive: false, idempotent: true },
};
const inWorkspace = {
  ...listThings,
  path: "/api/organizations/:tenantId/workspaces/:workspaceId/things",
};

const signedOut: AuthorizationSnapshot = {
  enabledModules: new Set(),
  actor: undefined,
  isSystemAdmin: false,
  tenantId: undefined,
  workspaceId: undefined,
  membershipRoles: undefined,
  workspaceAuthorized: false,
};
const ada = { userId: "ada", headers: new Headers() };
const signedIn = { ...signedOut, actor: ada };
const outsider = { ...signedIn, tenantId: "acme" };
const withRole = (role: string) => ({ ...outsider, membershipRoles: new Set([role]) });
/** An API key that belongs to an organization, used by the member who created it. */
const withKey = (...permissions: string[]) => ({
  ...withRole("member"),
  actor: { ...ada, credential: "key" as const, keyTenantId: "acme", permissions },
});

/** The decision as one line: `allowed`, `requires_context`, or the reason for the refusal. */
const decide = (caller: AuthorizationSnapshot, operation: OperationContract) => {
  const decision = evaluateOperationAccess(caller, operation);
  return decision.allowed
    ? decision.status
    : `${decision.error.code}: ${decision.error.message}`;
};

describe("who may call an operation", () => {
  it("lets anyone call a public operation, even about an organization they do not belong to", () => {
    const unsubscribe = { ...listThings, access: "public" as const };
    expect(decide(signedOut, unsubscribe)).toBe("allowed");
    expect(decide(outsider, unsubscribe)).toBe("allowed");
  });

  it("asks everyone else to sign in", () => {
    const refusal = "unauthorized: Please sign in to continue.";
    expect(decide(signedOut, listThings)).toBe(refusal);
    expect(decide(signedOut, { ...listThings, access: "user" })).toBe(refusal);
  });

  it("needs no organization for an operation about the signed-in user", () => {
    expect(decide(signedIn, { ...listThings, access: "user", path: "/api/me" })).toBe("allowed");
  });

  it("keeps product administration to product administrators, whatever their role in an organization", () => {
    const reviewFeedback = { ...listThings, access: "systemAdmin" as const, path: "/api/admin" };
    const refusal = "forbidden: Product administrator access required.";
    expect(decide(signedIn, reviewFeedback)).toBe(refusal);
    expect(decide(withRole("owner"), reviewFeedback)).toBe(refusal);
    expect(decide({ ...signedIn, isSystemAdmin: true }, reviewFeedback)).toBe("allowed");
  });
});

describe("modules", () => {
  const listCampaigns = { ...listThings, module: "campaigns" };
  const refusal = "module_disabled: This module is not enabled.";

  it("hides an operation whose module is off", () => {
    expect(decide(withRole("owner"), listCampaigns)).toBe(refusal);
    expect(
      decide({ ...withRole("owner"), enabledModules: new Set(["automations"]) }, listCampaigns),
    ).toBe(refusal);
    expect(decide(signedOut, { ...listCampaigns, access: "public" })).toBe(refusal);
  });

  it("reads the ENABLED_MODULES setting with or without spaces", () => {
    const both = new Set(["campaigns", "automations"]);
    expect(enabledModules({ ENABLED_MODULES: "campaigns,automations" })).toEqual(both);
    expect(enabledModules({ ENABLED_MODULES: " campaigns, automations ,, " })).toEqual(both);
    expect(enabledModules({ ENABLED_MODULES: "" })).toEqual(new Set());
    expect(enabledModules({})).toEqual(new Set());
  });

  it("shows it once the module is on", () => {
    const caller = { ...withRole("member"), enabledModules: new Set(["campaigns"]) };
    expect(decide(caller, listCampaigns)).toBe("allowed");
  });
});

describe("API keys and connected apps", () => {
  const refusal = "forbidden: This credential does not permit this operation.";

  it("can do only what they were granted, public operations included", () => {
    expect(decide(withKey("op:listThings"), listThings)).toBe("allowed");
    expect(decide(withKey("op:somethingElse"), listThings)).toBe(refusal);
    expect(decide(withKey(), { ...listThings, access: "public" })).toBe(refusal);
  });

  it("can do nothing when the credential lists no grants at all", () => {
    const actor = { ...ada, credential: "oauth" as const };
    expect(decide({ ...withRole("owner"), actor }, listThings)).toBe(refusal);
  });

  it("never gain more than the person's own role", () => {
    expect(decide(withKey("api:read"), { ...listThings, access: "admin" })).toBe(
      "forbidden: Organization membership or role required",
    );
  });

  it("cannot use an organization's key for anything outside an organization", () => {
    const listOrganizations = { ...listThings, access: "user" as const, path: "/api/organizations" };
    expect(decide(withKey("api:read"), listOrganizations)).toBe(
      "forbidden: Organization keys require an organization-scoped operation.",
    );
    expect(decide(withRole("member"), listOrganizations)).toBe("allowed");
  });

  it("may always ask who they are and what they can do", () => {
    const getCapabilities = {
      ...listThings,
      access: "user" as const,
      path: "/api/capabilities",
      protocol: "Tells a client what it may call",
    };
    expect(decide(withKey(), getCapabilities)).toBe("allowed");
  });
});

describe("roles in an organization", () => {
  const noRole = "forbidden: Organization membership or role required";
  const notOwner = "forbidden: Organization owner access required.";

  it.each([
    { role: "member", access: "member", decision: "allowed" },
    { role: "member", access: "admin", decision: noRole },
    { role: "member", access: "owner", decision: noRole },
    { role: "admin", access: "member", decision: "allowed" },
    { role: "admin", access: "admin", decision: "allowed" },
    { role: "admin", access: "owner", decision: notOwner },
    { role: "owner", access: "member", decision: "allowed" },
    { role: "owner", access: "admin", decision: "allowed" },
    { role: "owner", access: "owner", decision: "allowed" },
  ] as const)("$role calling an operation for $access", ({ role, access, decision }) => {
    expect(decide(withRole(role), { ...listThings, access })).toBe(decision);
  });

  it("refuses people who are not members of the organization", () => {
    expect(decide(outsider, listThings)).toBe(noRole);
  });

  it.each(["member", "admin", "owner"] as const)(
    "asks for an organization before judging an operation for %s",
    (access) => {
      expect(decide(signedIn, { ...listThings, access })).toBe("requires_context");
    },
  );
});

describe("workspaces", () => {
  const inDesign = { ...withRole("member"), workspaceId: "design" };

  it("are open only to people assigned to them", () => {
    expect(decide(inDesign, inWorkspace)).toBe(
      "forbidden: You are not assigned to this workspace.",
    );
    expect(decide({ ...inDesign, workspaceAuthorized: true }, inWorkspace)).toBe("allowed");
  });

  it("must be chosen before an operation inside one can be judged", () => {
    expect(decide(withRole("owner"), inWorkspace)).toBe("requires_context");
  });

  it("mean nothing without their organization", () => {
    const profile = { ...listThings, access: "user" as const, path: "/api/me" };
    expect(decide({ ...signedIn, workspaceId: "design" }, profile)).toBe("requires_context");
  });
});
