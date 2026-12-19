import { Option, Schema } from "effect";

export const NativeTargetSchema = Schema.Literals([
  "rendering",
  "agent-runtime",
]);
export const nativeTargets = ["rendering", "agent-runtime"] as const;
export type NativeTarget = typeof NativeTargetSchema.Type;

const BoundedNativeIdentifier = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(256)),
);

export const NativeMessageSchema = Schema.Struct({
  eventId: BoundedNativeIdentifier,
  tenantId: BoundedNativeIdentifier,
  databaseId: BoundedNativeIdentifier,
});
export type NativeMessage = typeof NativeMessageSchema.Type;

export const nativeEventTypes = new Set([
  "native.requested",
  "native.resumed",
  "native.cancelled",
  "native.completed",
]);

const decodeNativeMessageOption =
  Schema.decodeUnknownOption(NativeMessageSchema);

// unknown-input: user/API event references are validated before dispatch.
export function validNativeMessage(value: unknown): value is NativeMessage {
  return Option.isSome(decodeNativeMessageOption(value));
}

/** Constant-time digest comparison also avoids leaking secret length. */
export async function bridgeAuthorized(
  request: Request,
  secret: string | undefined,
) {
  if (!secret || secret.length < 32) return false;
  const supplied =
    request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const digest = (value: string) =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const [a, b] = await Promise.all([digest(secret), digest(supplied)]);
  const bBytes = new Uint8Array(b);
  return (
    new Uint8Array(a).reduce(
      (different, byte, index) => different | (byte ^ (bBytes[index] ?? 0)),
      0,
    ) === 0
  );
}

export const eventWorkflowId = async (tenantId: string, eventId: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([tenantId, eventId])),
  );
  return `event-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

export const nativeEventId = (
  kind: "created" | "requested" | "completed" | "cancelled",
  tenantId: string,
  jobId: string,
) => `native:${kind}:${tenantId}:${jobId}`;

/** Bounded, unambiguous event references for long job and approval identifiers. */
export const nativeResumeEventId = async (
  jobId: string,
  reference: string,
  tenantId?: string,
) => {
  const input =
    tenantId !== undefined
      ? JSON.stringify([tenantId, jobId, reference])
      : JSON.stringify([jobId, reference]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return `native-resume-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};
