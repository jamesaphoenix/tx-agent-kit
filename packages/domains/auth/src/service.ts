import { ControlDatabase, attempt } from "@tx-agent-kit/runtime";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import type { ApiKeyPublic, UserPublic } from "./api";
import { controlTables, user } from "./schema";
import { apikey, internalControlTables } from "./schema.internal";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _authDtoParity: [
  CheckDtoParity<UserPublic, typeof user.$inferSelect>,
  CheckDtoParity<
    ApiKeyPublic,
    Pick<
      typeof apikey.$inferSelect,
      "id" | "name" | "prefix" | "expiresAt" | "enabled" | "createdAt"
    >
  >,
] = [
  [true, true],
  [true, true],
];
void _authDtoParity;

/** Combined Better Auth Drizzle adapter schema owned by the auth domain. */
export const authAdapterSchema = {
  ...controlTables,
  ...internalControlTables,
};

export class AuthDirectory extends Context.Service<AuthDirectory>()(
  "@tx-agent-kit/auth/service/AuthDirectory",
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
