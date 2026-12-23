import { Data, Effect, Metric, Result } from "effect";
import {
  captureServerException,
  currentTrace,
  failureResponse,
  fromCause,
  observe,
  traceCarrier,
  unavailableResponse,
  type DomainError,
  type TelemetryConfig,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import {
  operations,
  protocolRoutes,
  untracedOperations,
} from "@tx-agent-kit/application";
import { isSiteRequest } from "../routes/site";

const routePattern = (path: string) =>
  new RegExp(
    "^" +
      path
        .split("/")
        .map((part) =>
          part === "*"
            ? ".*"
            : part.startsWith(":")
              ? "[^/]+"
              : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        )
        .join("/") +
      "/?$",
  );
const routes = operations.map((operation) => ({
  method: operation.method,
  route: operation.path,
  pattern: routePattern(operation.path),
}));
const protocols = protocolRoutes.map(({ path }) => ({
  route: path,
  pattern: routePattern(path),
}));
const untracedPatterns = untracedOperations.map((operation) =>
  routePattern(operation.path),
);
/** Exact health route only, GET or HEAD: frequent probes skip spans, metrics, logs and trace headers. */
export function isUntracedProbe(request: Request) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const path = new URL(request.url).pathname;
  return untracedPatterns.some((pattern) => pattern.test(path));
}
const authRoutes = new Set([
  "/api/auth/sign-up/email",
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/get-session",
  "/api/auth/request-password-reset",
  "/api/auth/reset-password",
  "/api/auth/verify-email",
]);
/** Raw URLs, query strings and IDs never become span names or metric labels. */
export function httpRoute(request: Request) {
  const path = new URL(request.url).pathname;
  const route = routes.find(
    (route) => route.method === request.method && route.pattern.test(path),
  );
  if (route) return route.route;
  if (authRoutes.has(path) || path === "/mcp") return path;
  return protocols.find(({ pattern }) => pattern.test(path))?.route ?? "unmatched";
}
/** An answer of 500 or more, with the reason for the log, Sentry and the trace. */
class HttpFailure extends Data.TaggedError("HttpFailure")<{
  readonly message: string;
  readonly cause: DomainError | undefined;
  readonly status: number;
  readonly trace: TraceCarrier | null;
}> {
  readonly code = "unavailable";
}

/** Tells the caller the trace of their request, for when they ask us about it. */
const withTrace = ({ body, status, headers }: Response, trace: TraceCarrier | null) => {
  const traced = new Headers(headers);
  if (trace) {
    traced.set("traceparent", trace.traceparent);
    traced.set("x-request-id", trace.traceparent.split("-")[1]);
  }
  return new Response(body, { status, headers: traced });
};

const ERROR_CODE_BY_STATUS: ReadonlyMap<number, string> = new Map([
  [400, "invalid"],
  [401, "unauthorized"],
  [403, "forbidden"],
  [404, "not_found"],
  [409, "conflict"],
  [429, "rate_limited"],
]);

const requests = Metric.counter("http.server.requests", { incremental: true });
const duration = Metric.histogram("http.server.duration", {
  boundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 5000, 30000],
});
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);

/**
 * The one place where a request can fail. A handler answers or throws. The caller gets to read a
 * mistake of their own. Of a failure of ours they only hear that there was one: the reason goes to
 * the log and to Sentry.
 */
export async function observeHttp(
  request: Request,
  config: TelemetryConfig,
  handler: (request: Request) => Promise<Response>,
): Promise<Response> {
  if (!isUntracedProbe(request) && !isSiteRequest(new URL(request.url)))
    return measure(request, config, handler);
  try {
    return await handler(request);
  } catch (error) {
    // These are too many to measure, but a failure still has to show.
    return measure(request, config, () => Promise.reject(error));
  }
}

const measure = (
  request: Request,
  config: TelemetryConfig,
  handler: (request: Request) => Promise<Response>,
): Promise<Response> => {
  const route = httpRoute(request);
  const method = METHODS.has(request.method) ? request.method : "OTHER";
  const program = Effect.gen(function* () {
    const started = Date.now();
    const carrier = yield* currentTrace;
    const headers = new Headers(request.headers);
    headers.delete("tracestate");
    if (carrier) {
      headers.set("traceparent", carrier.traceparent);
      if (carrier.tracestate) headers.set("tracestate", carrier.tracestate);
    }
    const requestInit: RequestInit & { duplex?: "half" } = {
      headers,
      ...(request.body !== null ? { duplex: "half" as const } : {}),
    };
    const answer = yield* Effect.tryPromise({
      try: () => handler(new Request(request, requestInit)),
      catch: fromCause,
    }).pipe(Effect.result);
    const response = Result.match(answer, {
      onSuccess: (response) => response,
      onFailure: ({ code, message }) =>
        code === "unavailable" ? unavailableResponse() : failureResponse(code, message),
    });
    const { status } = response;
    const attributes = {
      "http.request.method": method,
      "http.route": route,
      "http.response.status_code": status,
      ...(status < 400
        ? {}
        : {
            "error.code":
              ERROR_CODE_BY_STATUS.get(status) ?? (status >= 500 ? "unavailable" : "http_error"),
          }),
    };
    yield* Effect.annotateCurrentSpan(attributes);
    const metricAttributes = { ...attributes, "http.response.status_code": String(status) };
    yield* Metric.update(Metric.withAttributes(requests, metricAttributes), 1);
    yield* Metric.update(
      Metric.withAttributes(duration, metricAttributes),
      Date.now() - started,
    );

    const reason = Result.isFailure(answer) ? answer.failure : undefined;
    if (status < 500) {
      yield* (status < 400
        ? Effect.logDebug("HTTP request completed")
        : Effect.logWarning("HTTP request rejected", reason)
      ).pipe(Effect.annotateLogs(attributes));
      return withTrace(response, carrier);
    }

    const { body } = response;
    if (body !== null) yield* Effect.promise(() => body.cancel().catch(() => {}));
    const failed = new HttpFailure({
      message: `HTTP ${status} on ${method} ${route}`,
      cause: reason,
      status,
      trace: carrier,
    });
    yield* Effect.logError("HTTP request failed", failed).pipe(
      Effect.annotateLogs(attributes),
    );
    // In the background, so that a slow Sentry never delays the answer.
    yield* Effect.promise(() =>
      captureServerException(config, {
        errorType: failed.cause?._tag ?? "HttpServerError",
        message: failed.cause?.message ?? failed.message,
        route,
        method,
        statusCode: status,
        trace: carrier,
      }),
    ).pipe(Effect.forkDetach({ startImmediately: true }));
    return yield* failed;
  });
  return Effect.runPromise(
    observe(program, "http.request", config, traceCarrier(request.headers)).pipe(
      Effect.catchTag("HttpFailure", ({ status, trace }) =>
        Effect.succeed(withTrace(unavailableResponse(status), trace)),
      ),
    ),
  );
};
