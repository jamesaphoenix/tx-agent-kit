import { project } from "@tx-agent-kit/config";
import {
  FeedbackHubService,
  verifyEmailFeedbackToken,
  type FeedbackHubSource,
  type FeedbackSentiment,
  type FeedbackSinceWindow,
  type FeedbackTriageStatus,
  type FeedbackTriageUpdateRequest,
} from "@tx-agent-kit/feedback";
import { failure, type EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl } from "../platform/context";

export function resolveFeedbackAppId(
  env: Pick<EdgeEnv, "FEEDBACK_APP_ID">,
): string {
  const configured = env.FEEDBACK_APP_ID?.trim();
  return configured && configured.length > 0 ? configured : project.slug;
}

export const getPrivateFeedbackSummary = (
  env: EdgeEnv,
  input: {
    readonly since?: FeedbackSinceWindow | undefined;
    readonly redactPii?: boolean | undefined;
  } = {},
) =>
  inControl(
    env,
    FeedbackHubService.use((s) =>
      s.getSummary({
        app: resolveFeedbackAppId(env),
        since: input.since,
        redactPii: input.redactPii,
      }),
    ),
    FeedbackHubService.Live,
  );

export const listPrivateFeedbackItems = (
  env: EdgeEnv,
  input: {
    readonly source?: FeedbackHubSource | undefined;
    readonly status?: FeedbackTriageStatus | undefined;
    readonly sentiment?: FeedbackSentiment | undefined;
    readonly since?: FeedbackSinceWindow | undefined;
    readonly q?: string | undefined;
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
    readonly redactPii?: boolean | undefined;
  } = {},
) =>
  inControl(
    env,
    FeedbackHubService.use((s) =>
      s.listItems({
        app: resolveFeedbackAppId(env),
        source: input.source,
        status: input.status,
        sentiment: input.sentiment,
        since: input.since,
        q: input.q,
        limit: input.limit,
        cursor: input.cursor,
        redactPii: input.redactPii,
      }),
    ),
    FeedbackHubService.Live,
  );

export const getPrivateFeedbackRankings = (
  env: EdgeEnv,
  input: { readonly since?: FeedbackSinceWindow | undefined } = {},
) =>
  inControl(
    env,
    FeedbackHubService.use((s) =>
      s.getRankings({
        app: resolveFeedbackAppId(env),
        since: input.since,
      }),
    ),
    FeedbackHubService.Live,
  );

export const updatePrivateFeedbackTriage = (
  env: EdgeEnv,
  input: {
    readonly source: FeedbackHubSource;
    readonly id: string;
    readonly patch: FeedbackTriageUpdateRequest;
    readonly updatedBy: string | null;
  },
) =>
  inControl(
    env,
    FeedbackHubService.use((s) => s.updateTriage(input)),
    FeedbackHubService.Live,
  );

export const getEmailFeedbackSessionByToken = (env: EdgeEnv, token: string) =>
  Effect.gen(function* () {
    const decoded = verifyEmailFeedbackToken(token, env.AUTH_SECRET);
    if (!decoded) {
      return yield* failure("invalid", "Invalid or expired feedback link.");
    }
    return yield* inControl(
      env,
      FeedbackHubService.use((s) =>
        s.getEmailFeedbackSession({
          userId: decoded.userId,
          source: decoded.source,
        }),
      ),
      FeedbackHubService.Live,
    );
  });

export const submitEmailFeedbackByToken = (
  env: EdgeEnv,
  input: {
    readonly token: string;
    readonly reason: string;
    readonly details?: string | null | undefined;
  },
) =>
  Effect.gen(function* () {
    const decoded = verifyEmailFeedbackToken(input.token, env.AUTH_SECRET);
    if (!decoded) {
      return yield* failure("invalid", "Invalid or expired feedback link.");
    }
    return yield* inControl(
      env,
      FeedbackHubService.use((s) =>
        s.submitEmailFeedback({
          userId: decoded.userId,
          email: decoded.email,
          source: decoded.source,
          reason: input.reason,
          details: input.details,
        }),
      ),
      FeedbackHubService.Live,
    );
  });
