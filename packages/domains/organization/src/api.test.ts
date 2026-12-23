import { describe, expect, it } from "vitest";
import { createInvitationFactory } from "./testing";
import { workerContext } from "@tx-agent-kit/testing";

describe("organization factories", () => {
  it("does not require nullable teamId in invitation factory", () => {
    const row = createInvitationFactory(workerContext, {
      organizationId: "org-1",
      inviterId: "user-1",
    });
    expect(row.teamId).toBeNull();
  });
});
