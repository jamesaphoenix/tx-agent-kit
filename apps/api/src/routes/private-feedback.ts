import {
  getPrivateFeedbackRankings,
  getPrivateFeedbackSummary,
  listPrivateFeedbackItems,
  operationsById,
  updatePrivateFeedbackTriage,
  verifyFeedbackApiToken,
} from "@tx-agent-kit/application";
import {
  failure,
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
  const decode = Schema.decodeEffect(Schema.toCodecStringTree(input));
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
const decodeBody = Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject));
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

const methodNotAllowed = () => Response.json({ error: "Method not allowed" }, { status: 405 });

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

  const { pathname, searchParams } = new URL(request.url);
  const carrier = traceCarrier(request.headers);
  try {
    const answer = reads.get(pathname);
    if (answer)
      return request.method === "GET"
        ? await run(answer(env, searchParams, carrier))
        : methodNotAllowed();
    const item = TRIAGE_PATH.exec(pathname);
    if (item) {
      if (request.method !== "PATCH") return methodNotAllowed();
      const path = { source: item[1], id: item[2] };
      return await run(triage(env, await request.text(), path, carrier));
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    const { message, httpApiStatus } = fromCause(error);
    return Response.json({ error: message }, { status: httpApiStatus });
  }
}
