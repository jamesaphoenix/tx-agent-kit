import { attempt, connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import { eq } from "drizzle-orm";
import { member } from "./schema";

/** The first 100 members of an organization, read by a job that has no signed-in actor. */
export const organizationMemberIds = (
  control: DatabaseBinding,
  organizationId: string,
) =>
  attempt(() =>
    connect(control)
      .select({ userId: member.userId })
      .from(member)
      .where(eq(member.organizationId, organizationId))
      .limit(100),
  );
