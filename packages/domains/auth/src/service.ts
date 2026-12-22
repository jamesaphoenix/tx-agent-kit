import { ControlDatabase, attempt } from "@tx-agent-kit/runtime";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { apikey, controlTables, user } from "./schema";
import { internalControlTables } from "./schema.internal";

/** Combined Better Auth Drizzle adapter schema owned by the auth domain. */
export const authAdapterSchema = {
  ...controlTables,
  ...internalControlTables,
};

export class AuthDirectory extends Context.Service<AuthDirectory>()(
  "@domains/auth/service/AuthDirectory",
  {
    make: Effect.gen(function* () {
      const { client: db } = yield* ControlDatabase;
      return {
        findUserEmail: (userId: string) =>
          attempt(() =>
            db
              .select({ email: user.email })
              .from(user)
              .where(eq(user.id, userId))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0]?.email)),
        findUserEmailVerified: (userId: string) =>
          attempt(() =>
            db
              .select({ email: user.email, emailVerified: user.emailVerified })
              .from(user)
              .where(eq(user.id, userId))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
        listApiKeys: (tenantId: string) =>
          attempt(() =>
            db
              .select({
                id: apikey.id,
                name: apikey.name,
                prefix: apikey.prefix,
                expiresAt: apikey.expiresAt,
                enabled: apikey.enabled,
                createdAt: apikey.createdAt,
              })
              .from(apikey)
              .where(eq(apikey.referenceId, tenantId)),
          ),
        findApiKey: (tenantId: string, id: string) =>
          attempt(() =>
            db
              .select({
                id: apikey.id,
                name: apikey.name,
                prefix: apikey.prefix,
                expiresAt: apikey.expiresAt,
                enabled: apikey.enabled,
                createdAt: apikey.createdAt,
              })
              .from(apikey)
              .where(and(eq(apikey.id, id), eq(apikey.referenceId, tenantId)))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
