import {
  attempt,
  authDatabaseProvider,
  Database,
  failure,
  type DomainError,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { and, eq } from "drizzle-orm";
import { Console, Context, Effect, Layer } from "effect";
import {
  EmailSendListQuery,
  type EmailPreferencePublic,
  type EmailSendRecord,
} from "./api";
import { emailPreferences, emailSends } from "./schema";

type CheckDtoParity<
  Dto,
  Row extends Dto,
  Omitted extends keyof Row = never,
> = [
  Exclude<keyof Row, Omitted> extends keyof Dto ? true : never,
  keyof Dto extends Exclude<keyof Row, Omitted> ? true : never,
];
const _emailDtoParity: [
  CheckDtoParity<EmailSendRecord, typeof emailSends.$inferSelect>,
  CheckDtoParity<
    EmailPreferencePublic,
    typeof emailPreferences.$inferSelect,
    "token"
  >,
] = [
  [true, true],
  [true, true],
];
void _emailDtoParity;

const EmailSendTableQuery = defineTableListQuery(emailSends, {
  name: EmailSendListQuery.name,
  id: emailSends.id,
  defaultSort: EmailSendListQuery.defaultSort,
  sortable: {
    createdAt: emailSends.createdAt,
    status: emailSends.status,
    id: emailSends.id,
  },
  filters: {
    status: {
      column: emailSends.status,
      filter: Filter.enum([
        "pending",
        "sent",
        "suppressed",
        "failed",
        "expired",
      ]),
    },
    recipient: { column: emailSends.recipient, filter: Filter.text() },
  },
});

export function emailDeliveryStatus(
  env: Pick<
    EdgeEnv,
    "ENVIRONMENT" | "LOCAL_EXTERNAL_EFFECTS" | "RESEND_API_KEY" | "EMAIL_FROM"
  >,
) {
  if (
    env.ENVIRONMENT === "local" &&
    (env.LOCAL_EXTERNAL_EFFECTS !== "true" || !env.RESEND_API_KEY)
  )
    return {
      mode: "preview" as const,
      message:
        "Email is previewed locally. Copy an invitation link to share it; no email is sent.",
    };
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM)
    return {
      mode: "unconfigured" as const,
      message: "Email sending is not configured. Contact your administrator.",
    };
  return {
    mode: "enabled" as const,
    message:
      "Invitation email is enabled. Pending means the invitation has not been accepted.",
  };
}

export class Email extends Context.Service<Email>()("@tx-agent-kit/email/service/Email", {
  make: Effect.gen(function* () {
    const { tenantId, tenantClient: db } = yield* Database;
    return {
      previews: () =>
        attempt(() =>
          db
            .select()
            .from(emailSends)
            .where(eq(emailSends.tenantId, tenantId))
            .limit(100),
        ),
      previewsPage: (
        input: ListQueryInput<typeof EmailSendListQuery> = {},
      ) =>
        runListQuery(db, emailSends, EmailSendTableQuery, input, {
          scopeKey: `tenant:${tenantId}`,
          where: [eq(emailSends.tenantId, tenantId)],
          dialect: authDatabaseProvider,
        }).pipe(
          Effect.mapError((err) =>
            err._tag === "QueryError"
              ? failure("invalid", err.message)
              : failure("unavailable", err.message),
          ),
        ),
      preferences: (recipient: string) =>
        attempt(() =>
          db
            .select({
              id: emailPreferences.id,
              tenantId: emailPreferences.tenantId,
              recipient: emailPreferences.recipient,
              unsubscribedAt: emailPreferences.unsubscribedAt,
            })
            .from(emailPreferences)
            .where(
              and(
                eq(emailPreferences.tenantId, tenantId),
                eq(emailPreferences.recipient, recipient),
              ),
            ),
        ),
      enqueue: (id: string, recipient: string, subject: string, body: string) =>
        attempt(() =>
          db
            .insert(emailSends)
            .values({
              id,
              tenantId,
              recipient,
              subject,
              body,
              createdAt: Date.now(),
            })
            .onConflictDoNothing(),
        ),
      setPreference: (recipient: string, subscribed: boolean) =>
        attempt(() =>
          db
            .insert(emailPreferences)
            .values({
              id: crypto.randomUUID(),
              tenantId,
              recipient,
              token: crypto.randomUUID(),
              unsubscribedAt: subscribed ? null : Date.now(),
            })
            .onConflictDoUpdate({
              target: [emailPreferences.tenantId, emailPreferences.recipient],
              set: { unsubscribedAt: subscribed ? null : Date.now() },
            }),
        ).pipe(Effect.as({ ok: true })),
      unsubscribe: (token: string) =>
        attempt(() =>
          db
            .update(emailPreferences)
            .set({ unsubscribedAt: Date.now() })
            .where(
              and(
                eq(emailPreferences.tenantId, tenantId),
                eq(emailPreferences.token, token),
              ),
            ),
        ),
    };
  }),
}) {
  static readonly Live = Layer.effect(this, this.make);
}

export type EmailDeliveryConfig = {
  readonly local: boolean;
  readonly apiKey?: string;
  readonly from?: string;
};

export class EmailDelivery extends Context.Service<
  EmailDelivery,
  {
    readonly send: (
      to: string,
      subject: string,
      text: string,
      key: string,
    ) => Effect.Effect<void, DomainError>;
  }
>()("@tx-agent-kit/email/service/EmailDelivery") {}

export const emailDeliveryLayer = (
  config: EmailDeliveryConfig,
  transport: typeof fetch = fetch,
) =>
  Layer.succeed(EmailDelivery, {
    send: (to, subject, text, key) =>
      Effect.gen(function* () {
        if (config.local && !config.apiKey) {
          yield* Console.log("Local auth email preview", {
            to,
            subject,
            text,
          });
          return;
        }
        if (!config.apiKey || !config.from)
          return yield* failure("invalid", "Email delivery is not configured");
        const response = yield* attempt(() =>
          transport("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${config.apiKey}`,
              "Content-Type": "application/json",
              "Idempotency-Key": key,
            },
            body: JSON.stringify({ from: config.from, to, subject, text }),
          }),
        );
        if (!response.ok)
          return yield* failure("invalid", `Email delivery failed: ${response.status}`);
      }),
  });
