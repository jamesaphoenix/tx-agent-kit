import { Schema } from "effect";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const UserPublicSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  emailVerified: Schema.Boolean,
  image: Schema.NullOr(Schema.String),
  createdAt: Schema.DateFromString,
  updatedAt: Schema.DateFromString,
});
export type UserPublic = typeof UserPublicSchema.Type;

/** Public API key metadata projection (never includes secret hash or internal rate-limit columns). */
export const ApiKeyPublicSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  prefix: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.DateFromString),
  enabled: Schema.NullOr(Schema.Boolean),
  createdAt: Schema.DateFromString,
});
export type ApiKeyPublic = typeof ApiKeyPublicSchema.Type;

export const AuthErrors = AppHttpErrors;
