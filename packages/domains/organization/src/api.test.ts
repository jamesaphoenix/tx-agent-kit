import { describe, expect, it } from "vitest";
import { TeamMemberPublicSchema } from "./api";
import { createInvitationFactory } from "./testing";

describe("organization public api and factories", () => {
  it("omits internal membershipKey from TeamMemberPublicSchema", () => {
    expect("membershipKey" in TeamMemberPublicSchema.fields).toBe(false);
  });

  it("does not require nullable teamId in invitation factory", () => {
    const row = createInvitationFactory({
      organizationId: "org-1",
      inviterId: "user-1",
    });
    expect(row.teamId).toBeNull();
  });
});
