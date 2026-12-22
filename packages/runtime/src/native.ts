export const nativeTargets = ["rendering", "agent-runtime"] as const;
export type NativeTarget = (typeof nativeTargets)[number];

/** Names the outbox event about a native job, and the database it is in. */
export interface NativeMessage {
  readonly eventId: string;
  readonly tenantId: string;
  readonly databaseId: string;
}

export const nativeEventId = (
  kind: "created" | "requested" | "completed" | "cancelled",
  tenantId: string,
  jobId: string,
) => `native:${kind}:${tenantId}:${jobId}`;

/** Hashed, because a job and an approval request can both have a long id of their own. */
export const nativeResumeEventId = async (
  tenantId: string,
  jobId: string,
  reference: string,
) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([tenantId, jobId, reference])),
  );
  return `native-resume-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};
