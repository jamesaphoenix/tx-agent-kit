import { Effect } from "effect";
import {
  enrollEventCampaigns,
  eventRecipients,
  loadDomainEvent,
  notifyEventRecipient,
  publishDomainEvent,
  resolveTenant,
  sendPendingEmails,
  supportedEvents,
  sweepAutomations,
  sweepCampaigns,
  type Actor,
  type createApplication,
} from "@tx-agent-kit/application";
import { type LocalRuntimeFailure } from "@tx-agent-kit/local-runtime";
import { type AppEnv, type DomainError } from "@tx-agent-kit/runtime";

export interface DrainLocalJobsInput {
  readonly app: Pick<ReturnType<typeof createApplication>, "execute">;
  readonly env: AppEnv;
  readonly actor: Actor;
  readonly context: {
    readonly tenantId?: string | undefined;
  };
}

export const parseEnabledModules = (
  raw: string | undefined,
): readonly string[] =>
  raw
    ?.split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0) ?? [];

/**
 * Drain pending Postgres domain_events directly in Node via @tx-agent-kit/application
 * without spawning an HTTP server or external worker simulator.
 */
export const drainLocalJobs = (
  local: DrainLocalJobsInput,
): Effect.Effect<
  {
    readonly completed: number;
    readonly nativePending: number;
    readonly sent: number;
  },
  LocalRuntimeFailure | DomainError
> =>
  Effect.gen(function* () {
    const tenantId = local.context.tenantId ?? "";
    const rows = yield* local.app.execute("listJobs", { tenantId }, local.actor);

    const unpublished = rows.filter((row) => row.publishedAt === null);
    const nativePending = unpublished.filter((row) =>
      row.type.startsWith("native."),
    ).length;

    let completed = 0;
    for (const row of unpublished) {
      if (row.type.startsWith("native.") || !supportedEvents.has(row.type)) {
        continue;
      }
      const event = yield* loadDomainEvent(local.env, row.tenantId, row.id);
      const recipients = yield* eventRecipients(local.env, row.tenantId, event);
      for (const recipient of recipients) {
        yield* notifyEventRecipient(local.env, row.tenantId, event, recipient);
      }
      yield* enrollEventCampaigns(local.env, row.tenantId, event, recipients);
      yield* publishDomainEvent(local.env, row.tenantId, row.id);
      completed += 1;
    }

    const { database: db } = yield* resolveTenant(local.env, tenantId);
    const modules = parseEnabledModules(local.env.ENABLED_MODULES);
    if (modules.includes("campaigns")) {
      yield* sweepCampaigns(db);
    }
    if (modules.includes("automations")) {
      yield* sweepAutomations(db, local.env);
    }
    const email = yield* sendPendingEmails(db, local.env);
    return { completed, nativePending, sent: email.sent };
  });
