import { failure, failureResponse } from "@tx-agent-kit/runtime/errors";

/** Enough for any JSON. Let a browser send files to the file storage itself. */
const MAX_BODY_BYTES = 1024 * 1024;

/** How many lists and objects may lie inside each other. */
const MAX_JSON_DEPTH = 100;

/** Quotes, brackets and escapes. The two halves that an emoji can be written as are one escape. */
const JSON_SIGNS = /["[\]{}]|\\(?:ud[89ab]..\\ud[c-f]..|u....|.)/gi;
const HALF_PAIR = /^\\ud[89a-f]..$/i;

const NULL_CHARACTER = "A text cannot contain a null character.";

const findProblemInJson = (json: string): string | undefined => {
  let depth = 0;
  let inText = false;
  for (const [sign] of json.matchAll(JSON_SIGNS)) {
    if (sign === "\\u0000") return NULL_CHARACTER;
    if (HALF_PAIR.test(sign)) return "A text contains half of an emoji or another character.";
    if (sign === '"') inText = !inText;
    else if (!inText) depth += "[{".includes(sign) ? 1 : -1;
    if (depth > MAX_JSON_DEPTH) return "This JSON is nested too deeply.";
  }
  return undefined;
};

const findProblem = ({ url, headers }: Request, body: string): string | undefined => {
  if (url.includes("%00")) return NULL_CHARACTER;
  if (!headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))
    return findProblemInJson(body);
  return body.includes("%00") || body.includes("\0") ? NULL_CHARACTER : undefined;
};

/**
 * Reads a request before anything else does. It refuses one that is too large, so that no caller
 * fills the memory. It also refuses what only programs send, and what would look like a failure of
 * ours further on: a null character or half of an emoji, which a database may not store, and JSON
 * so deep that reading it runs out of stack.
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
  const problem = findProblem(request, new TextDecoder().decode(body));
  if (problem) return failureResponse("invalid", problem);
  if (request.body === null) return handle(request);
  const { url, method, headers } = request;
  // Cloudflare passes on the body of a GET too, but a new request may not have one.
  const hasBody = size > 0 && method !== "GET" && method !== "HEAD";
  return handle(new Request(url, { method, headers, body: hasBody ? body : null }));
}
