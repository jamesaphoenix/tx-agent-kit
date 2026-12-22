import { createSelectSchema } from "drizzle-orm/effect-schema";
import { publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { apikey } from "./schema";

/** What an API key looks like after it is created: never its hash, permissions or usage. */
export const ApiKeyPublicSchema = publicRecord(createSelectSchema(apikey), {
  public: ["id", "name", "prefix", "enabled", "expiresAt", "createdAt"],
  private: [
    "configId",
    "start",
    "referenceId",
    "key",
    "refillInterval",
    "refillAmount",
    "lastRefillAt",
    "rateLimitEnabled",
    "rateLimitTimeWindow",
    "rateLimitMax",
    "requestCount",
    "remaining",
    "lastRequest",
    "updatedAt",
    "permissions",
    "metadata",
  ],
});

export const AuthErrors = AppHttpErrors;
