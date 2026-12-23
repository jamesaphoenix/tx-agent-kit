import { failureResponse } from "@tx-agent-kit/runtime/errors";

/** Enough for any JSON. Let a browser send files to the file storage itself. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Reads the body before anything else, and refuses a larger one, so that no caller fills the memory. */
export async function withBoundedBody(
  request: Request,
  handle: (request: Request) => Promise<Response>,
): Promise<Response> {
  if (request.body === null) return handle(request);
  let size = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) controller.terminate();
      else controller.enqueue(chunk);
    },
  });
  // Undefined when the caller hangs up halfway. That is no failure of ours, so it raises no alert.
  const body = await new Response(request.body.pipeThrough(counted))
    .arrayBuffer()
    .catch(() => undefined);
  if (size > MAX_BODY_BYTES) return failureResponse("invalid", "This request is too large.", 413);
  if (!body) return failureResponse("invalid", "This request did not arrive completely.");
  const { url, method, headers } = request;
  // Cloudflare passes on the body of a GET too, but a new request may not have one.
  const hasBody = size > 0 && method !== "GET" && method !== "HEAD";
  return handle(new Request(url, { method, headers, body: hasBody ? body : null }));
}
