const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const COMPACT_MAX_BODY_BYTES = 256 * 1024;

export function maxBodyBytesForPath(pathname: string): number {
  if (
    pathname === "/api/billing/webhook" ||
    pathname.startsWith("/api/internal/native/") ||
    pathname.startsWith("/v1/private/feedback/") ||
    pathname === "/v1/email/feedback" ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/")
  ) {
    return COMPACT_MAX_BODY_BYTES;
  }
  return DEFAULT_MAX_BODY_BYTES;
}

/** Reads a request body up to a limit, so one caller cannot fill the memory. */
export async function readBoundedWebRequest(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly response: Response }
> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return { ok: true, request };
  }
  const rawLength = request.headers.get("content-length")?.trim();
  if (rawLength !== undefined) {
    if (!/^\d+$/.test(rawLength)) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: Response.json(
          { error: "Invalid Content-Length header" },
          { status: 400 },
        ),
      };
    }
    if (Number(rawLength) > maxBytes) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: Response.json(
          { error: "Payload Too Large" },
          { status: 413 },
        ),
      };
    }
  }
  if (request.body === null) {
    return { ok: true, request };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let streamDone = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        return {
          ok: false,
          response: Response.json(
            { error: "Payload Too Large" },
            { status: 413 },
          ),
        };
      }
      chunks.push(value);
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    ok: true,
    request: new Request(request.url, {
      method: request.method,
      headers: request.headers,
      ...(totalBytes > 0 ? { body } : {}),
    }),
  };
}
