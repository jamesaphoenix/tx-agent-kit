import {
  getPrivateFeedbackRankings,
  getPrivateFeedbackSummary,
  listPrivateFeedbackItems,
  operationsById,
  refuseUnknownFields,
  updatePrivateFeedbackTriage,
  verifyFeedbackApiToken,
} from "@tx-agent-kit/application";
import { FeedbackTriageUpdateRequestSchema } from "@tx-agent-kit/application/api";
import {
  failure,
  failureResponse,
  fromCause,
  observe,
  run,
  traceCarrier,
  type AppEnv,
  type DomainError,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";

const invalid = (error: Schema.SchemaError) => failure("invalid", error.message);

/** Reads the query string by the rules of the matching admin operation, then makes the same call. */
const read = <Input, Output>(
  span: string,
  input: Schema.Decoder<Input>,
  call: (env: AppEnv, input: Input) => Effect.Effect<Output, DomainError>,
) => {
  const decode = Schema.decodeEffect(Schema.toCodecStringTree(input), refuseUnknownFields);
  return (env: AppEnv, query: URLSearchParams, carrier: TraceCarrier | undefined) =>
    // An empty value counts as not given.
    decode(Object.fromEntries([...query].filter(([, value]) => value !== ""))).pipe(
      Effect.mapError(invalid),
      Effect.flatMap((value) => observe(call(env, value), span, env, carrier)),
      Effect.map((body) => Response.json(body)),
    );
};

const reads = new Map([
  [
    "/v1/private/feedback/summary",
    read(
      "feedback.private.summary",
      operationsById.getAdminFeedbackSummary.input,
      getPrivateFeedbackSummary,
    ),
  ],
  [
    "/v1/private/feedback/items",
    read(
      "feedback.private.items",
      operationsById.listAdminFeedbackItems.input,
      listPrivateFeedbackItems,
    ),
  ],
  [
    "/v1/private/feedback/rankings",
    read(
      "feedback.private.rankings",
      operationsById.getAdminFeedbackRankings.input,
      getPrivateFeedbackRankings,
    ),
  ],
]);

const TRIAGE_PATH = /^\/v1\/private\/feedback\/items\/([^/]+)\/([^/]+)$/;
const decodePath = Schema.decodeEffect(
  Schema.Struct({ source: Schema.StringFromUriComponent, id: Schema.StringFromUriComponent }),
);
const decodeBody = Schema.decodeEffect(
  Schema.fromJsonString(FeedbackTriageUpdateRequestSchema),
  refuseUnknownFields,
);
const decodeTriage = Schema.decodeUnknownEffect(operationsById.updateAdminFeedbackTriage.input);

const triage = (
  env: AppEnv,
  body: string,
  path: { readonly source: string; readonly id: string },
  carrier: TraceCarrier | undefined,
) =>
  Effect.all([decodeBody(body), decodePath(path)]).pipe(
    Effect.flatMap(([fields, item]) => decodeTriage({ ...fields, ...item })),
    Effect.mapError(invalid),
    Effect.flatMap(({ source, id, ...patch }) =>
      observe(
        updatePrivateFeedbackTriage(env, { source, id, patch, updatedBy: null }),
        "feedback.private.triage",
        env,
        carrier,
      ),
    ),
    Effect.map((result) => Response.json(result)),
  );

const methodNotAllowed = (allow: string) =>
  new Response(null, { status: 405, headers: { allow } });

export async function handlePrivateFeedback(
  request: Request,
  env: AppEnv,
): Promise<Response> {
  const authStatus = verifyFeedbackApiToken(
    request.headers.get("authorization"),
    env.FEEDBACK_API_TOKEN,
  );
  if (authStatus === "unconfigured") {
    return failureResponse(
      "module_disabled",
      "Set FEEDBACK_API_TOKEN to enable the private feedback API.",
    );
  }
  if (authStatus === "unauthorized") {
    return failureResponse("unauthorized", "The feedback API token is wrong.");
  }

  const { pathname, searchParams } = new URL(request.url);
  const carrier = traceCarrier(request.headers);
  try {
    const answer = reads.get(pathname);
    if (answer)
      return request.method === "GET"
        ? await run(answer(env, searchParams, carrier))
        : methodNotAllowed("GET");
    const item = TRIAGE_PATH.exec(pathname);
    if (item) {
      if (request.method !== "PATCH") return methodNotAllowed("PATCH");
      const path = { source: item[1], id: item[2] };
      return await run(triage(env, await request.text(), path, carrier));
    }
    return failureResponse("not_found", "There is no such feedback route.");
  } catch (error) {
    const { code, message } = fromCause(error);
    return failureResponse(code, message);
  }
}
