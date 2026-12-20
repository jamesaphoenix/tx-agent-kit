import {
  getPrivateFeedbackRankings,
  getPrivateFeedbackSummary,
  listPrivateFeedbackItems,
  updatePrivateFeedbackTriage,
  verifyFeedbackApiToken,
} from "@tx-agent-kit/application";
import {
  FeedbackHubSourceSchema,
  FeedbackSentimentSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
  FeedbackTriageUpdateRequestSchema,
  QueryBooleanSchema,
  QueryLimitSchema,
} from "@tx-agent-kit/application/api";
import {
  observe,
  run,
  traceCarrier,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { Option, Schema } from "effect";

const decodeSince = Schema.decodeUnknownOption(FeedbackSinceWindowSchema);
const decodeSource = Schema.decodeUnknownOption(FeedbackHubSourceSchema);
const decodeStatus = Schema.decodeUnknownOption(FeedbackTriageStatusSchema);
const decodeSentiment = Schema.decodeUnknownOption(FeedbackSentimentSchema);
const decodeBool = Schema.decodeUnknownOption(QueryBooleanSchema);
const decodeLimit = Schema.decodeUnknownOption(QueryLimitSchema);
const decodeTriageBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(FeedbackTriageUpdateRequestSchema),
);

const TRIAGE_PATH_RE = /^\/v1\/private\/feedback\/items\/([^/]+)\/([^/]+)$/;

function decodeOptionalParam<A>(
  searchParams: URLSearchParams,
  name: string,
  decoder: (value: string) => Option.Option<A>,
): { readonly ok: true; readonly value: A | undefined } | { readonly ok: false; readonly message: string } {
  const raw = searchParams.get(name);
  if (raw === null || raw === "") {
    return { ok: true, value: undefined };
  }
  const parsed = decoder(raw);
  if (Option.isNone(parsed)) {
    return { ok: false, message: `Invalid query parameter: ${name}` };
  }
  return { ok: true, value: parsed.value };
}

function errorStatusFromDomainError(error: Error | { readonly code?: string }): number {
  const code = "code" in error ? error.code : undefined;
  switch (code) {
    case "invalid":
      return 400;
    case "unauthorized":
      return 401;
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "conflict":
      return 409;
    default:
      return 503;
  }
}

export async function handlePrivateFeedback(
  request: Request,
  env: AppEnv,
): Promise<Response> {
  const authStatus = verifyFeedbackApiToken(
    request.headers.get("authorization"),
    env.FEEDBACK_API_TOKEN,
  );
  if (authStatus === "unconfigured") {
    return Response.json(
      { error: "Private feedback API is not configured." },
      { status: 503 },
    );
  }
  if (authStatus === "unauthorized") {
    return Response.json(
      { error: "Invalid feedback API token." },
      { status: 401 },
    );
  }

  const url = new URL(request.url);
  const { pathname, searchParams } = url;
  const method = request.method.toUpperCase();
  const carrier = traceCarrier(request.headers);

  try {
    if (pathname === "/v1/private/feedback/summary") {
      if (method !== "GET") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }
      const since = decodeOptionalParam(searchParams, "since", decodeSince);
      if (!since.ok) {
        return Response.json({ error: since.message }, { status: 400 });
      }
      const redactPii = decodeOptionalParam(
        searchParams,
        "redactPii",
        decodeBool,
      );
      if (!redactPii.ok) {
        return Response.json({ error: redactPii.message }, { status: 400 });
      }
      const data = await run(
        observe(
          getPrivateFeedbackSummary(env, {
            since: since.value,
            redactPii: redactPii.value,
          }),
          "feedback.private.summary",
          env,
          carrier,
        ),
      );
      return Response.json(data);
    }

    if (pathname === "/v1/private/feedback/items") {
      if (method !== "GET") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }
      const source = decodeOptionalParam(searchParams, "source", decodeSource);
      if (!source.ok) {
        return Response.json({ error: source.message }, { status: 400 });
      }
      const status = decodeOptionalParam(searchParams, "status", decodeStatus);
      if (!status.ok) {
        return Response.json({ error: status.message }, { status: 400 });
      }
      const sentiment = decodeOptionalParam(
        searchParams,
        "sentiment",
        decodeSentiment,
      );
      if (!sentiment.ok) {
        return Response.json({ error: sentiment.message }, { status: 400 });
      }
      const since = decodeOptionalParam(searchParams, "since", decodeSince);
      if (!since.ok) {
        return Response.json({ error: since.message }, { status: 400 });
      }
      const limit = decodeOptionalParam(searchParams, "limit", decodeLimit);
      if (!limit.ok) {
        return Response.json({ error: limit.message }, { status: 400 });
      }
      const redactPii = decodeOptionalParam(
        searchParams,
        "redactPii",
        decodeBool,
      );
      if (!redactPii.ok) {
        return Response.json({ error: redactPii.message }, { status: 400 });
      }
      const rawQuery = searchParams.get("q");
      if (rawQuery !== null && rawQuery.length > 200) {
        return Response.json(
          { error: "Query parameter q must be at most 200 characters." },
          { status: 400 },
        );
      }
      const rawCursor = searchParams.get("cursor");
      if (rawCursor !== null && rawCursor.length > 300) {
        return Response.json(
          { error: "Query parameter cursor is too long." },
          { status: 400 },
        );
      }

      const data = await run(
        observe(
          listPrivateFeedbackItems(env, {
            source: source.value,
            status: status.value,
            sentiment: sentiment.value,
            since: since.value,
            q: rawQuery ?? undefined,
            limit: limit.value,
            cursor: rawCursor ?? undefined,
            redactPii: redactPii.value,
          }),
          "feedback.private.items",
          env,
          carrier,
        ),
      );
      return Response.json(data);
    }

    if (pathname === "/v1/private/feedback/rankings") {
      if (method !== "GET") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }
      const since = decodeOptionalParam(searchParams, "since", decodeSince);
      if (!since.ok) {
        return Response.json({ error: since.message }, { status: 400 });
      }
      const data = await run(
        observe(
          getPrivateFeedbackRankings(env, { since: since.value }),
          "feedback.private.rankings",
          env,
          carrier,
        ),
      );
      return Response.json(data);
    }

    const triageMatch = TRIAGE_PATH_RE.exec(pathname);
    if (triageMatch) {
      if (method !== "PATCH") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }
      let decodedSourceSegment: string;
      let decodedIdSegment: string;
      try {
        decodedSourceSegment = decodeURIComponent(triageMatch[1]!);
        decodedIdSegment = decodeURIComponent(triageMatch[2]!);
      } catch {
        return Response.json(
          { error: "Malformed path encoding." },
          { status: 400 },
        );
      }
      const sourceOpt = decodeSource(decodedSourceSegment);
      if (Option.isNone(sourceOpt)) {
        return Response.json(
          { error: `Invalid feedback source: ${decodedSourceSegment}` },
          { status: 400 },
        );
      }
      const rawText = await request.text();
      const bodyOpt = decodeTriageBody(rawText);
      if (Option.isNone(bodyOpt)) {
        return Response.json(
          { error: "Invalid JSON triage payload." },
          { status: 400 },
        );
      }
      const patch = bodyOpt.value;
      if (
        patch.status === undefined &&
        patch.triageNote === undefined &&
        patch.linearIssueUrl === undefined
      ) {
        return Response.json(
          {
            error:
              "At least one of status, triageNote, or linearIssueUrl must be provided.",
          },
          { status: 400 },
        );
      }

      const updated = await run(
        observe(
          updatePrivateFeedbackTriage(env, {
            source: sourceOpt.value,
            id: decodedIdSegment,
            patch,
            updatedBy: null,
          }),
          "feedback.private.triage",
          env,
          carrier,
        ),
      );
      return Response.json(updated);
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    const errObj =
      error instanceof Error ? error : new Error("Feedback operation failed.");
    const status = errorStatusFromDomainError(
      error as Error | { readonly code?: string },
    );
    return Response.json({ error: errObj.message }, { status });
  }
}
