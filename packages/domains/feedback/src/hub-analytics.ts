import { Option, Schema } from "effect";
import {
  FEEDBACK_HUB_SOURCES,
  FeedbackHubSourceSchema,
  type FeedbackHubSource,
  type FeedbackRatingRankingItem,
  type FeedbackResponseRate,
  type FeedbackSentiment,
  type FeedbackSinceWindow,
  type FeedbackTriageStatus,
  type PrivateFeedbackItem,
  type PrivateFeedbackItemsResponse,
  type PrivateFeedbackRankingsResponse,
  type PrivateFeedbackSummaryResponse,
} from "./api";
import { feedbackRequests } from "./schema";

const DAY_MS = 86_400_000;

export function redactFeedbackEmail(email: string | null): string | null {
  if (!email) return null;
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return "[redacted]";
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  return `${local.charAt(0)}***@${domain}`;
}

export function sinceThresholdMs(
  since: FeedbackSinceWindow,
  nowMs = Date.now(),
): number | null {
  switch (since) {
    case "7d":
      return nowMs - 7 * DAY_MS;
    case "30d":
      return nowMs - 30 * DAY_MS;
    case "90d":
      return nowMs - 90 * DAY_MS;
    case "all":
      return null;
  }
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeRatePercent(asked: number, answered: number): number {
  return asked > 0 ? round1((answered / asked) * 100) : 0;
}

const FeedbackCursorSchema = Schema.Struct({
  createdAt: Schema.String,
  source: FeedbackHubSourceSchema,
  id: Schema.String,
});

const decodeFeedbackCursorJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(FeedbackCursorSchema),
);

export function encodeFeedbackCursor(
  createdAt: string,
  source: FeedbackHubSource,
  id: string,
): string {
  return Buffer.from(JSON.stringify({ createdAt, source, id }), "utf8").toString(
    "base64url",
  );
}

export function decodeFeedbackCursor(
  raw: string | undefined,
): {
  readonly createdAt: string;
  readonly source: FeedbackHubSource;
  readonly id: string;
} | null {
  if (!raw) return null;
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const decoded = decodeFeedbackCursorJson(text);
  return Option.isSome(decoded) ? decoded.value : null;
}

export function compareItemsNewestFirst(
  a: PrivateFeedbackItem,
  b: PrivateFeedbackItem,
): number {
  const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (diff !== 0) return diff;
  return `${b.source}:${b.id}`.localeCompare(`${a.source}:${a.id}`);
}

export interface FeedbackRatingRowInput {
  readonly surface: string;
  readonly targetKey: string;
  readonly rating: number;
  readonly reasonTag: string | null;
  readonly updatedAt: number;
}

interface RatingDistribution {
  readonly "1": number;
  readonly "2": number;
  readonly "3": number;
  readonly "4": number;
  readonly "5": number;
}

interface RatingBucket {
  readonly key: string;
  readonly label: string;
  readonly votes: number;
  readonly sum: number;
  readonly positive: number;
  readonly distribution: RatingDistribution;
  readonly reasonTags: Readonly<Record<string, number>>;
  readonly recentVotes7d: number;
  readonly recentSum7d: number;
}

const createRatingBucket = (
  key: string,
  row: FeedbackRatingRowInput,
): RatingBucket => ({
  key,
  label: `${row.surface} / ${row.targetKey}`,
  votes: 0,
  sum: 0,
  positive: 0,
  distribution: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 },
  reasonTags: {},
  recentVotes7d: 0,
  recentSum7d: 0,
});

const incrementRatingDistribution = (
  distribution: RatingDistribution,
  rating: number,
): RatingDistribution => {
  switch (rating) {
    case 1:
      return { ...distribution, "1": distribution["1"] + 1 };
    case 2:
      return { ...distribution, "2": distribution["2"] + 1 };
    case 3:
      return { ...distribution, "3": distribution["3"] + 1 };
    case 4:
      return { ...distribution, "4": distribution["4"] + 1 };
    case 5:
      return { ...distribution, "5": distribution["5"] + 1 };
    default:
      return distribution;
  }
};

const addRatingToBucket = (
  bucket: RatingBucket,
  row: FeedbackRatingRowInput,
  sevenDaysAgo: number,
): RatingBucket => {
  const tag = row.reasonTag?.trim();
  const reasonTags = tag
    ? { ...bucket.reasonTags, [tag]: (bucket.reasonTags[tag] ?? 0) + 1 }
    : bucket.reasonTags;
  const isRecent = row.updatedAt >= sevenDaysAgo;

  return {
    ...bucket,
    votes: bucket.votes + 1,
    sum: bucket.sum + row.rating,
    positive: bucket.positive + (row.rating >= 4 ? 1 : 0),
    distribution: incrementRatingDistribution(bucket.distribution, row.rating),
    reasonTags,
    recentVotes7d: bucket.recentVotes7d + (isRecent ? 1 : 0),
    recentSum7d: bucket.recentSum7d + (isRecent ? row.rating : 0),
  };
};

const toRankingItem = (bucket: RatingBucket): FeedbackRatingRankingItem => ({
  key: bucket.key,
  label: bucket.label,
  votes: bucket.votes,
  averageRating: round2(bucket.sum / bucket.votes),
  positiveRatePercent: round1((bucket.positive / bucket.votes) * 100),
  distribution: { ...bucket.distribution },
  reasonTags: { ...bucket.reasonTags },
  recentVotes7d: bucket.recentVotes7d,
  recentAverage7d:
    bucket.recentVotes7d > 0
      ? round2(bucket.recentSum7d / bucket.recentVotes7d)
      : null,
});

const compareRankingItems = (
  a: FeedbackRatingRankingItem,
  b: FeedbackRatingRankingItem,
): number => {
  if (b.votes !== a.votes) return b.votes - a.votes;
  if (b.averageRating !== a.averageRating)
    return b.averageRating - a.averageRating;
  return a.key.localeCompare(b.key);
};

/** Pure rankings aggregation from `feedback_ratings` rows. */
export function computeFeedbackRankings(
  rows: ReadonlyArray<FeedbackRatingRowInput>,
  options: {
    readonly app: string;
    readonly since: FeedbackSinceWindow;
    readonly nowMs?: number | undefined;
  },
): PrivateFeedbackRankingsResponse {
  const nowMs = options.nowMs ?? Date.now();
  const threshold = sinceThresholdMs(options.since, nowMs);
  const sevenDaysAgo = nowMs - 7 * DAY_MS;

  const filtered =
    threshold === null
      ? rows
      : rows.filter((row) => row.updatedAt >= threshold);

  const buckets = new Map<string, RatingBucket>();
  for (const row of filtered) {
    const key = `${row.surface}:${row.targetKey}`;
    const existing = buckets.get(key) ?? createRatingBucket(key, row);
    buckets.set(key, addRatingToBucket(existing, row, sevenDaysAgo));
  }

  const items = [...buckets.values()]
    .map(toRankingItem)
    .sort(compareRankingItems);

  return {
    app: options.app,
    kind: "ratings",
    since: options.since,
    totalVotes: filtered.length,
    items,
  };
}

/** Pure summary builder over normalized unified items and response-rate rows. */
export function buildFeedbackSummary(input: {
  readonly app: string;
  readonly since: FeedbackSinceWindow;
  readonly items: ReadonlyArray<PrivateFeedbackItem>;
  readonly responseRates: ReadonlyArray<FeedbackResponseRate>;
  readonly generatedAt?: string | undefined;
}): PrivateFeedbackSummaryResponse {
  const sorted = [...input.items].sort(compareItemsNewestFirst);
  const byStatus = { new: 0, reviewed: 0, resolved: 0, ignored: 0 };
  const bySentiment = { positive: 0, neutral: 0, negative: 0 };
  const sourceStats = new Map<
    FeedbackHubSource,
    { count: number; untriagedCount: number }
  >();
  for (const source of FEEDBACK_HUB_SOURCES) {
    sourceStats.set(source, { count: 0, untriagedCount: 0 });
  }
  const reasonCounts = new Map<
    string,
    { source: FeedbackHubSource; category: string; count: number }
  >();

  for (const item of sorted) {
    byStatus[item.status] += 1;
    bySentiment[item.sentiment] += 1;
    const stat = sourceStats.get(item.source);
    if (stat) {
      stat.count += 1;
      if (item.status === "new") stat.untriagedCount += 1;
    }
    if (item.category) {
      const key = `${item.source}:${item.category}`;
      const existing = reasonCounts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        reasonCounts.set(key, {
          source: item.source,
          category: item.category,
          count: 1,
        });
      }
    }
  }

  const topReasons = [...reasonCounts.values()]
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))
    .slice(0, 12);

  const latestNegative = sorted
    .filter((item) => item.sentiment === "negative")
    .slice(0, 5);

  return {
    app: input.app,
    since: input.since,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    totals: {
      totalItems: sorted.length,
      untriagedCount: byStatus.new,
      byStatus,
      bySentiment,
      bySource: FEEDBACK_HUB_SOURCES.map((source) => ({
        source,
        count: sourceStats.get(source)?.count ?? 0,
        untriagedCount: sourceStats.get(source)?.untriagedCount ?? 0,
      })),
    },
    responseRates: [...input.responseRates],
    topReasons,
    highlights: { latestNegative },
  };
}

/** Pure filter and cursor pagination over normalized unified items. */
export function filterAndPaginateFeedbackItems(
  items: ReadonlyArray<PrivateFeedbackItem>,
  options: {
    readonly app: string;
    readonly source?: FeedbackHubSource | undefined;
    readonly status?: FeedbackTriageStatus | undefined;
    readonly sentiment?: FeedbackSentiment | undefined;
    readonly q?: string | undefined;
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
  },
): PrivateFeedbackItemsResponse {
  const sorted = [...items].sort(compareItemsNewestFirst);
  const query = options.q?.trim().toLowerCase() ?? "";

  const filtered = sorted.filter((item) => {
    if (options.source && item.source !== options.source) return false;
    if (options.status && item.status !== options.status) return false;
    if (options.sentiment && item.sentiment !== options.sentiment) return false;
    if (query.length > 0) {
      const hay =
        `${item.summary} ${item.details ?? ""} ${item.category ?? ""} ${item.actorEmail ?? ""} ${item.actorName ?? ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const totalMatching = filtered.length;
  const parsedCursor = decodeFeedbackCursor(options.cursor);
  const afterCursor = parsedCursor
    ? filtered.filter((item) => {
        const cmpTime =
          Date.parse(item.createdAt) - Date.parse(parsedCursor.createdAt);
        if (cmpTime < 0) return true;
        if (cmpTime > 0) return false;
        return (
          `${item.source}:${item.id}`.localeCompare(
            `${parsedCursor.source}:${parsedCursor.id}`,
          ) < 0
        );
      })
    : filtered;

  const pageLimit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const page = afterCursor.slice(0, pageLimit);
  const last = page.at(-1);
  const nextCursor =
    afterCursor.length > pageLimit && last
      ? encodeFeedbackCursor(last.createdAt, last.source, last.id)
      : null;

  return {
    app: options.app,
    items: page,
    nextCursor,
    totalMatching,
  };
}

export function mapFeatureRequestFallbackStatus(
  status: typeof feedbackRequests.$inferSelect.status,
): FeedbackTriageStatus {
  switch (status) {
    case "done":
      return "resolved";
    case "declined":
      return "ignored";
    case "planned":
    case "in_progress":
      return "reviewed";
    default:
      return "new";
  }
}

export function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
