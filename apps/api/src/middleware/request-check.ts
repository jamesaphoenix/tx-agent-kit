import { failure, failureResponse } from "@tx-agent-kit/runtime/errors";

/** Enough for any JSON. Let a browser send files to the file storage itself. */
const MAX_BODY_BYTES = 1024 * 1024;

/** A backslash in front of this one, unless that is escaped itself, would make it plain text. */
const NULL_IN_JSON = /(?<!\\)(?:\\\\)*\\u0000/;

const hasNullCharacter = ({ url, headers }: Request, body: string) =>
  url.includes("%00") ||
  (headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")
    ? body.includes("%00") || body.includes("\0")
    : NULL_IN_JSON.test(body));

/**
 * Reads a request before anything else does. It refuses one that is too large, so that no caller
 * fills the memory. It also refuses a null character: nobody types one, but programs that look for
 * holes send it, and a database that cannot store it would make that look like a failure of ours.
 */
export async function withCheckedRequest(
  request: Request,
  handle: (request: Request) => Promise<Response>,
): Promise<Response> {
  let size = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) controller.terminate();
      else controller.enqueue(chunk);
    },
  });
  let body = new ArrayBuffer(0);
  try {
    body = await new Response(request.body?.pipeThrough(counted)).arrayBuffer();
  } catch (error) {
    // The caller hung up halfway. That is no failure of ours, so it raises no alert.
    if (size <= MAX_BODY_BYTES)
      throw failure("invalid", "This request did not arrive completely.", error);
  }
  if (size > MAX_BODY_BYTES) return failureResponse("invalid", "This request is too large.", 413);
  if (hasNullCharacter(request, new TextDecoder().decode(body)))
    return failureResponse("invalid", "A text cannot contain a null character.");
  if (request.body === null) return handle(request);
  const { url, method, headers } = request;
  // Cloudflare passes on the body of a GET too, but a new request may not have one.
  const hasBody = size > 0 && method !== "GET" && method !== "HEAD";
  return handle(new Request(url, { method, headers, body: hasBody ? body : null }));
}
