// What a trace tells about a step: its name, its time, the attributes below and why it failed.
import { Cause, Exit, Tracer } from "effect";
import { errorText, redactTelemetry, safeCause } from "./safe-errors";

/** The spans of Effect's HTTP client have more, such as addresses and headers with secrets in them. */
const ATTRIBUTES = new Set([
  "db.query.text",
  "error.code",
  "error.type",
  "http.request.method",
  "http.response.status_code",
  "http.route",
  "operation.outcome",
]);

/** The status of a span has room for one text, so the text of an error names all of its causes. */
const reasonsOf = <E>(cause: Cause.Cause<E>) =>
  Cause.map(safeCause(cause), (error) => Object.assign(error, { message: errorText(error) }));

/** Keeps what a tracer sends free of the data that a request or an error has in it. */
export const safeTracer = (tracer: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    ...tracer,
    span: (options) => {
      const span = tracer.span(options);
      const attribute = span.attribute.bind(span);
      const end = span.end.bind(span);
      span.attribute = (key, value) => {
        if (ATTRIBUTES.has(key))
          attribute(key, typeof value === "string" ? redactTelemetry(value) : value);
      };
      span.end = (time, exit) =>
        end(time, Exit.isFailure(exit) ? Exit.failCause(reasonsOf(exit.cause)) : exit);
      return span;
    },
  });
