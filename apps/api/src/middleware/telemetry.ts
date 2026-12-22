import { Data, Effect, Metric } from "effect";
import {
  captureServerException,
  currentTrace,
  fromCause,
  observe,
  traceCarrier,
  type TelemetryConfig,
} from "@tx-agent-kit/runtime";
import { operations, untracedOperations } from "@tx-agent-kit/application";

const routePattern = (path: string) =>
  new RegExp(
    "^" +
      path
        .split("/")
        .map((part) =>
          part.startsWith(":")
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
  if (authRoutes.has(path)) return path;
  if (path.startsWith("/api/auth/")) return "/api/auth/*";
  if (path.startsWith("/api/internal/native/")) return "/api/internal/native/*";
  if (path.startsWith("/.well-known/")) return "/.well-known/*";
  if (path === "/mcp") return path;
  return "unmatched";
}
class HttpResponseError extends Data.TaggedError("HttpResponseError")<{
  readonly response: Response;
}> {
  readonly code = "unavailable";
}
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
/** HTTP/process boundary: include decoding, authentication and database acquisition failures. */
export async function observeHttp(
  request: Request,
  config: TelemetryConfig,
  handler: (request: Request) => Promise<Response>,
): Promise<Response> {
  if (isUntracedProbe(request)) return handler(request);
  const path = new URL(request.url).pathname;
  if (
    !path.startsWith("/api/") &&
    !path.startsWith("/.well-known/") &&
    path !== "/mcp"
  )
    return handler(request);
  const route = httpRoute(request);
  const method = [
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
    "HEAD",
  ].includes(request.method)
    ? request.method
    : "OTHER";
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
    let unhandledError: { readonly type: string; readonly message: string; readonly stack?: string } | undefined;
    let response = yield* Effect.tryPromise({
      try: () => handler(new Request(request, requestInit)),
      catch: fromCause,
    }).pipe(
      Effect.withSpan("http.handler"),
      Effect.catch((error) => {
        unhandledError = {
          type: error._tag,
          message: error.message,
        };
        return Effect.succeed(
          Response.json(
            {
              code: "unavailable",
              message: "The service is temporarily unavailable.",
            },
            { status: 503 },
          ),
        );
      }),
    );
    const attributes = {
      "http.request.method": method,
      "http.route": route,
      "http.response.status_code": response.status,
      ...(response.status < 400
        ? {}
        : {
            "error.code":
              ERROR_CODE_BY_STATUS.get(response.status) ??
              (response.status >= 500 ? "unavailable" : "http_error"),
          }),
    };
    yield* Effect.annotateCurrentSpan(attributes);
    const metricAttributes = {
      ...attributes,
      "http.response.status_code": String(response.status),
    };
    yield* Metric.update(Metric.withAttributes(requests, metricAttributes), 1);
    yield* Metric.update(
      Metric.withAttributes(duration, metricAttributes),
      Date.now() - started,
    );
    const log =
      response.status >= 500
        ? Effect.logError("HTTP request failed")
        : response.status >= 400
          ? Effect.logWarning("HTTP request rejected")
          : Effect.logInfo("HTTP request completed");
    yield* log.pipe(Effect.annotateLogs(attributes));
    if (response.status >= 500) {
      const { body, status } = response;
      // The report is sent in the background, so a slow Sentry never delays the answer.
      yield* Effect.promise(() =>
        captureServerException(config, {
          errorType: unhandledError?.type ?? "HttpServerError",
          message: unhandledError?.message ?? `HTTP ${status} on ${method} ${route}`,
          route,
          method,
          statusCode: status,
          trace: carrier,
        }),
      ).pipe(Effect.forkDetach({ startImmediately: true }));
      if (body !== null) {
        yield* Effect.promise(() => body.cancel().catch(() => {}));
      }
      const errorHeaders = new Headers({
        "content-type": "application/json",
      });
      if (carrier) {
        errorHeaders.set("traceparent", carrier.traceparent);
        errorHeaders.set("x-request-id", carrier.traceparent.split("-")[1]);
      }
      response = new Response(
        JSON.stringify({
          code: "unavailable",
          message: "The service is temporarily unavailable.",
        }),
        { status, headers: errorHeaders },
      );
      return yield* new HttpResponseError({ response });
    }
    const responseHeaders = new Headers(response.headers);
    if (carrier) {
      responseHeaders.set("traceparent", carrier.traceparent);
      responseHeaders.set("x-request-id", carrier.traceparent.split("-")[1]);
    }
    return new Response(response.body, {
      status: response.status,
      headers: responseHeaders,
    });
  });
  return Effect.runPromise(
    observe(
      program,
      "http.request",
      config,
      traceCarrier(request.headers),
    ).pipe(
      Effect.catchTag("HttpResponseError", (error) =>
        Effect.succeed(error.response),
      ),
    ),
  );
}
