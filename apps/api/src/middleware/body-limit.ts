import { failureResponse } from "@tx-agent-kit/runtime/errors";

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const COMPACT_MAX_BODY_BYTES = 256 * 1024;

export function maxBodyBytesForPath(pathname: string): number {
  if (
    pathname === "/api/billing/webhook" ||
    pathname.startsWith("/v1/private/feedback/") ||
    pathname === "/v1/email/feedback" ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/")
  ) {
    return COMPACT_MAX_BODY_BYTES;
  }
  return DEFAULT_MAX_BODY_BYTES;
}

/**
 * The same request with its body in memory, or the refusal of a body over the limit. One caller can
 * then not fill the memory.
 */
export async function withBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<Request | Response> {
  if (request.body === null) return request;
  const tooLarge = () => failureResponse("invalid", "This request is too large.", 413);
  if (Number(request.headers.get("content-length")) > maxBytes) {
    await request.body.cancel();
    return tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Returning from this loop cancels the rest of the body.
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxBytes) return tooLarge();
    chunks.push(chunk);
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    ...(size > 0 ? { body: Buffer.concat(chunks) } : {}),
  });
}
