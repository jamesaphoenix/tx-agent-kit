import { describe, expect, it } from "vitest";
import {
  buildFeedbackSummary,
  computeFeedbackRankings,
  filterAndPaginateFeedbackItems,
  redactFeedbackEmail,
} from "./hub";
import {
  buildEmailFeedbackLinks,
  createEmailFeedbackToken,
  verifyEmailFeedbackToken,
  verifyFeedbackApiToken,
} from "./tokens";
import type { PrivateFeedbackItem } from "./api";

describe("Feedback Growth Hub tokens and auth", () => {
  const secret = "test-signing-secret-with-at-least-32-chars";

  it("creates and verifies 30-day HMAC-SHA256 email feedback tokens", () => {
    const issuedAt = new Date("2026-10-01T12:00:00.000Z");
    const token = createEmailFeedbackToken(
      {
        userId: "user-42",
        email: "alice@example.test",
        source: "trial_exit",
      },
      secret,
      { issuedAt },
    );

    const decoded = verifyEmailFeedbackToken(token, secret, {
      now: new Date("2026-10-15T12:00:00.000Z"),
    });
    expect(decoded).toEqual({
      userId: "user-42",
      email: "alice@example.test",
      source: "trial_exit",
    });

    // Rejects expired token after 30 days.
    const expired = verifyEmailFeedbackToken(token, secret, {
      now: new Date("2026-11-05T12:00:00.000Z"),
    });
    expect(expired).toBeNull();

    // Rejects wrong secret and tampered signature/payload.
    expect(
      verifyEmailFeedbackToken(token, "wrong-secret-at-least-32-characters", {
        now: issuedAt,
      }),
    ).toBeNull();
    expect(
      verifyEmailFeedbackToken(`${token}x`, secret, { now: issuedAt }),
    ).toBeNull();
    const parts = token.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({ v: 1, uid: "user-99", src: "trial_exit", exp: 9999999999 }),
      "utf8",
    ).toString("base64url");
    expect(
      verifyEmailFeedbackToken(`${tamperedPayload}.${parts[1]}`, secret, {
        now: issuedAt,
      }),
    ).toBeNull();
  });

  it("builds deterministic 1-click email feedback links with shared token", () => {
    const issuedAt = new Date("2026-10-01T00:00:00.000Z");
    const linksA = buildEmailFeedbackLinks({
      userId: "user-1",
      email: "owner@example.test",
      source: "cancellation",
      secret,
      appUrl: "https://app.example.test",
      issuedAt,
    });
    const linksB = buildEmailFeedbackLinks({
      userId: "user-1",
      email: "owner@example.test",
      source: "cancellation",
      secret,
      appUrl: "https://app.example.test",
      issuedAt,
    });

    expect(linksA).toEqual(linksB);
    expect(linksA.length).toBeGreaterThanOrEqual(4);
    const first = new URL(linksA[0]!.url);
    expect(first.pathname).toBe("/email/feedback");
    expect(first.searchParams.get("reason")).toBe(linksA[0]!.reason);
    const verified = verifyEmailFeedbackToken(
      first.searchParams.get("token") ?? "",
      secret,
      { now: issuedAt },
    );
    expect(verified).toEqual({
      userId: "user-1",
      email: "owner@example.test",
      source: "cancellation",
    });
  });

  it("verifies private feedback API Bearer tokens in constant time and fails closed when unconfigured", () => {
    expect(verifyFeedbackApiToken("Bearer anything", undefined)).toBe(
      "unconfigured",
    );
    expect(verifyFeedbackApiToken("Bearer anything", "   ")).toBe(
      "unconfigured",
    );
    expect(verifyFeedbackApiToken(undefined, "prod-feedback-token")).toBe(
      "unauthorized",
    );
    expect(verifyFeedbackApiToken("Basic abc", "prod-feedback-token")).toBe(
      "unauthorized",
    );
    expect(verifyFeedbackApiToken("Bearer ", "prod-feedback-token")).toBe(
      "unauthorized",
    );
    expect(
      verifyFeedbackApiToken("Bearer wrong-token", "prod-feedback-token"),
    ).toBe("unauthorized");
    expect(
      verifyFeedbackApiToken(
        "Bearer prod-feedback-token",
        "prod-feedback-token",
      ),
    ).toBe("ok");
    expect(
      verifyFeedbackApiToken(
        "bearer prod-feedback-token",
        "prod-feedback-token",
      ),
    ).toBe("ok");
  });
});

describe("Feedback Growth Hub pure aggregation", () => {
  it("redacts actor emails cleanly", () => {
    expect(redactFeedbackEmail("alice@example.com")).toBe("a***@example.com");
    expect(redactFeedbackEmail("x@y.io")).toBe("x***@y.io");
    expect(redactFeedbackEmail("not-an-email")).toBe("[redacted]");
    expect(redactFeedbackEmail(null)).toBeNull();
  });

  it("aggregates ratings rankings with distribution, reasonTags, and 7d rolling stats", () => {
    const nowMs = Date.parse("2026-10-20T12:00:00.000Z");
    const day = 86_400_000;
    const result = computeFeedbackRankings(
      [
        {
          surface: "ai_output",
          targetKey: "draft-email",
          rating: 5,
          reasonTag: "accurate",
          updatedAt: nowMs - 2 * day,
        },
        {
          surface: "ai_output",
          targetKey: "draft-email",
          rating: 4,
          reasonTag: "accurate",
          updatedAt: nowMs - 3 * day,
        },
        {
          surface: "ai_output",
          targetKey: "draft-email",
          rating: 1,
          reasonTag: "too_generic",
          updatedAt: nowMs - 15 * day,
        },
        {
          surface: "feature",
          targetKey: "csv-export",
          rating: 5,
          reasonTag: null,
          updatedAt: nowMs - 40 * day,
        },
      ],
      { app: "tx-agent-kit", since: "30d", nowMs },
    );

    expect(result.app).toBe("tx-agent-kit");
    expect(result.kind).toBe("ratings");
    expect(result.since).toBe("30d");
    expect(result.totalVotes).toBe(3);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toEqual({
      key: "ai_output:draft-email",
      label: "ai_output / draft-email",
      votes: 3,
      averageRating: 3.33,
      positiveRatePercent: 66.7,
      distribution: { "1": 1, "2": 0, "3": 0, "4": 1, "5": 1 },
      reasonTags: { accurate: 2, too_generic: 1 },
      recentVotes7d: 2,
      recentAverage7d: 4.5,
    });
  });

  it("computes unified summary totals, topReasons, highlights, and cursor pagination", () => {
    const items: PrivateFeedbackItem[] = [
      {
        id: "r-1",
        app: "tx-agent-kit",
        source: "support_report",
        createdAt: "2026-10-20T10:00:00.000Z",
        updatedAt: "2026-10-20T10:00:00.000Z",
        status: "new",
        triageNote: null,
        linearIssueUrl: null,
        actorRole: "user",
        actorEmail: "alice@example.test",
        actorName: "Alice",
        rating: null,
        sentiment: "negative",
        category: "bug",
        summary: "[bug] Export button unresponsive",
        details: "Export button does not trigger download.",
        context: { route: "/data" },
      },
      {
        id: "e-1",
        app: "tx-agent-kit",
        source: "email_exit",
        createdAt: "2026-10-19T10:00:00.000Z",
        updatedAt: "2026-10-19T10:00:00.000Z",
        status: "reviewed",
        triageNote: "Pricing follow-up",
        linearIssueUrl: "https://linear.app/jud/issue/JUD-12",
        actorRole: "user",
        actorEmail: "bob@example.test",
        actorName: "Bob",
        rating: null,
        sentiment: "negative",
        category: "too_expensive",
        summary: "Email feedback (trial_exit): too_expensive",
        details: "Need a smaller starter tier.",
        context: { emailSource: "trial_exit" },
      },
      {
        id: "f-1",
        app: "tx-agent-kit",
        source: "feature_request",
        createdAt: "2026-10-18T10:00:00.000Z",
        updatedAt: "2026-10-18T10:00:00.000Z",
        status: "resolved",
        triageNote: null,
        linearIssueUrl: null,
        actorRole: "user",
        actorEmail: "carol@example.test",
        actorName: "Carol",
        rating: null,
        sentiment: "neutral",
        category: "done",
        summary: "Dark mode support",
        details: "Shipped dark mode.",
        context: { requestStatus: "done", voteCount: 12 },
      },
    ];

    const summary = buildFeedbackSummary({
      app: "tx-agent-kit",
      since: "30d",
      items,
      responseRates: [
        {
          channel: "stripe_cancellation",
          label: "Stripe cancellation survey",
          asked: 4,
          answered: 2,
          ratePercent: 50,
        },
      ],
      generatedAt: "2026-10-20T12:00:00.000Z",
    });

    expect(summary.totals.totalItems).toBe(3);
    expect(summary.totals.untriagedCount).toBe(1);
    expect(summary.totals.byStatus).toEqual({
      new: 1,
      reviewed: 1,
      resolved: 1,
      ignored: 0,
    });
    expect(summary.totals.bySentiment).toEqual({
      positive: 0,
      neutral: 1,
      negative: 2,
    });
    expect(summary.highlights.latestNegative.map((i) => i.id)).toEqual([
      "r-1",
      "e-1",
    ]);

    const page1 = filterAndPaginateFeedbackItems(items, {
      app: "tx-agent-kit",
      limit: 2,
    });
    expect(page1.totalMatching).toBe(3);
    expect(page1.items.map((i) => i.id)).toEqual(["r-1", "e-1"]);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = filterAndPaginateFeedbackItems(items, {
      app: "tx-agent-kit",
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((i) => i.id)).toEqual(["f-1"]);
    expect(page2.nextCursor).toBeNull();

    const filtered = filterAndPaginateFeedbackItems(items, {
      app: "tx-agent-kit",
      sentiment: "negative",
      q: "starter tier",
    });
    expect(filtered.items.map((i) => i.id)).toEqual(["e-1"]);
  });
});
