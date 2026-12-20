import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import {
  EMAIL_FEEDBACK_REASON_OPTIONS,
  EmailFeedbackSourceSchema,
  type EmailFeedbackReasonOption,
  type EmailFeedbackSource,
} from "./api";

const TOKEN_VERSION = 1;
const EMAIL_TOKEN_PREFIX = "email-feedback:v1:";
const EMAIL_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export const EMAIL_FEEDBACK_WEB_PATH = "/email/feedback";

export interface EmailFeedbackTokenPayload {
  readonly userId: string;
  readonly email?: string | null | undefined;
  readonly source: EmailFeedbackSource;
}

export interface EmailFeedbackReasonLink {
  readonly reason: string;
  readonly label: string;
  readonly url: string;
}

const EmailFeedbackWirePayloadSchema = Schema.Struct({
  v: Schema.Literal(TOKEN_VERSION),
  uid: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  src: EmailFeedbackSourceSchema,
  email: Schema.optional(Schema.NullOr(Schema.String)),
  exp: Schema.Finite,
});

const decodeWirePayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(EmailFeedbackWirePayloadSchema),
);

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function signEmailPayload(encoded: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${EMAIL_TOKEN_PREFIX}${encoded}`)
    .digest("base64url");
}

function constantTimeStringEqual(left: string, right: string): boolean {
  return timingSafeEqual(sha256(left), sha256(right));
}

/**
 * Constant-time Bearer token check for `/v1/private/feedback/*`.
 * Uses SHA-256 digests + `timingSafeEqual` so token length never leaks.
 * Fails closed with `"unconfigured"` when `FEEDBACK_API_TOKEN` is unset or empty.
 */
export function verifyFeedbackApiToken(
  authorizationHeader: string | null | undefined,
  configuredToken: string | null | undefined,
): "ok" | "unconfigured" | "unauthorized" {
  const expected = configuredToken?.trim() ?? "";
  if (expected.length === 0) {
    return "unconfigured";
  }
  const raw = authorizationHeader?.trim() ?? "";
  if (!raw.toLowerCase().startsWith("bearer ")) {
    return "unauthorized";
  }
  const provided = raw.slice(7).trim();
  if (provided.length === 0) {
    return "unauthorized";
  }
  return constantTimeStringEqual(provided, expected) ? "ok" : "unauthorized";
}

/**
 * Create a 30-day HMAC-SHA256 signed token for 1-click email feedback links.
 * Pass `issuedAt` to keep generated links byte-identical across retries.
 */
export function createEmailFeedbackToken(
  payload: EmailFeedbackTokenPayload,
  secret: string,
  options: { readonly issuedAt?: Date | undefined } = {},
): string {
  const issuedAtMs = options.issuedAt?.getTime() ?? Date.now();
  const wire = {
    v: TOKEN_VERSION,
    uid: payload.userId,
    src: payload.source,
    ...(payload.email !== undefined ? { email: payload.email } : {}),
    exp: Math.floor(issuedAtMs / 1000) + EMAIL_TOKEN_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(wire), "utf8").toString(
    "base64url",
  );
  const signature = signEmailPayload(encoded, secret);
  return `${encoded}.${signature}`;
}

/**
 * Verify a 30-day HMAC-SHA256 email feedback token with constant-time signature comparison.
 * Returns null if malformed, tampered, or expired.
 */
export function verifyEmailFeedbackToken(
  token: string,
  secret: string,
  options: { readonly now?: Date | undefined } = {},
): EmailFeedbackTokenPayload | null {
  if (!secret || secret.length === 0) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const encoded = parts[0];
  const signature = parts[1];
  if (!encoded || !signature) return null;

  const expectedSignature = signEmailPayload(encoded, secret);
  const expectedBuf = Buffer.from(expectedSignature, "utf8");
  const receivedBuf = Buffer.from(signature, "utf8");
  if (
    expectedBuf.length !== receivedBuf.length ||
    !timingSafeEqual(expectedBuf, receivedBuf)
  ) {
    return null;
  }

  const jsonText = Buffer.from(encoded, "base64url").toString("utf8");
  const decoded = decodeWirePayload(jsonText);
  if (Option.isNone(decoded)) return null;

  const nowSeconds = Math.floor((options.now?.getTime() ?? Date.now()) / 1000);
  if (decoded.value.exp < nowSeconds) return null;

  return {
    userId: decoded.value.uid,
    source: decoded.value.src,
    ...(decoded.value.email !== undefined ? { email: decoded.value.email } : {}),
  };
}

/**
 * Build 1-click email feedback URLs for trial exit, cancellation, or check-in emails.
 */
export function buildEmailFeedbackLinks(input: {
  readonly userId: string;
  readonly email?: string | null | undefined;
  readonly source: EmailFeedbackSource;
  readonly secret: string;
  readonly appUrl: string;
  readonly reasons?: ReadonlyArray<EmailFeedbackReasonOption> | undefined;
  readonly issuedAt?: Date | undefined;
}): ReadonlyArray<EmailFeedbackReasonLink> {
  const token = createEmailFeedbackToken(
    {
      userId: input.userId,
      source: input.source,
      ...(input.email !== undefined ? { email: input.email } : {}),
    },
    input.secret,
    input.issuedAt !== undefined ? { issuedAt: input.issuedAt } : {},
  );
  const base = input.appUrl.endsWith("/") ? input.appUrl : `${input.appUrl}/`;
  const options = input.reasons ?? EMAIL_FEEDBACK_REASON_OPTIONS;
  return options.map((option) => {
    const url = new URL(EMAIL_FEEDBACK_WEB_PATH, base);
    url.searchParams.set("token", token);
    url.searchParams.set("reason", option.reason);
    return {
      reason: option.reason,
      label: option.label,
      url: url.toString(),
    };
  });
}
