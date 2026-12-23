import {
  attempt,
  Database,
  failure,
  type DomainError,
  type EdgeEnv,
  recordColumns,
  required,
  runListQuery,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { and, eq } from "drizzle-orm";
import { Console, Context, Effect, Layer } from "effect";
import { EmailPreferencePublicSchema, EmailSendListQuery } from "./api";
import { emailPreferences, emailSends } from "./schema";

export function emailDeliveryStatus(
  env: Pick<EdgeEnv, "ENVIRONMENT" | "RESEND_API_KEY" | "EMAIL_FROM">,
) {
  if (env.ENVIRONMENT === "local" && !env.RESEND_API_KEY)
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

export class Email extends Context.Service<Email>()("@domains/email/service/Email", {
  make: Effect.gen(function* () {
    const { tenantId, tenantClient: db } = yield* Database;
    return {
      previewsPage: (
        input: ListQueryInput<typeof EmailSendListQuery> = {},
      ) =>
        runListQuery(db, emailSends, EmailSendListQuery, input, eq(emailSends.tenantId, tenantId)),
      preferences: (recipient: string) =>
        attempt(() =>
          db
            .select(
              recordColumns(emailPreferences, EmailPreferencePublicSchema),
            )
            .from(emailPreferences)
            .where(
              and(
                eq(emailPreferences.tenantId, tenantId),
                eq(emailPreferences.recipient, recipient),
              ),
            ),
        ),
      enqueue: (
        email: Pick<
          typeof emailSends.$inferSelect,
          "id" | "recipient" | "subject" | "body" | "transactional"
        >,
      ) =>
        attempt(() =>
          db
            .insert(emailSends)
            .values({ ...email, tenantId, createdAt: Date.now() })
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
            )
            .returning({ id: emailPreferences.id }),
        ).pipe(
          Effect.flatMap((rows) =>
            required(rows[0], "This unsubscribe link is not valid."),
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
>()("@domains/email/service/EmailDelivery") {}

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
