import { Array as Arr } from "effect";
import type { IncomingMessage } from "node:http";
import { maxBodyBytesForPath } from "./middleware/body-limit";

const INVALID_HOST_CHARS = /[\s/\\@?#]/;

function isInvalidHostHeader(host: string): boolean {
  if (host.length === 0 || INVALID_HOST_CHARS.test(host)) return true;
  for (let i = 0; i < host.length; i++) {
    const code = host.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

type NodeRequestConversion =
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

export function resolveRequestProtocol(
  req: Pick<IncomingMessage, "headers">,
  appUrl: string,
): "http:" | "https:" {
  if (process.env.TRUST_PROXY === "true") {
    const rawProto = req.headers["x-forwarded-proto"];
    const joined = Array.isArray(rawProto) ? rawProto.join(",") : rawProto;
    const rightmostProto = joined
      ?.split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length > 0)
      .at(-1);
    if (rightmostProto === "https") return "https:";
    if (rightmostProto === "http") return "http:";
  }
  try {
    const protocol = new URL(appUrl).protocol;
    if (protocol === "https:" || protocol === "http:") {
      return protocol;
    }
  } catch {
    /* ignore malformed APP_URL and fall back to http: */
  }
  return "http:";
}

function readBoundedNodeBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string }
> {
  return new Promise((resolveBody) => {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result:
        | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
        | {
            readonly ok: false;
            readonly status: 400 | 413;
            readonly error: string;
          },
    ) => {
      if (settled) return;
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
      resolveBody(result);
    };

    const onData = (chunk: Buffer | string) => {
      const bytes =
        typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        finish({ ok: false, status: 413, error: "Payload Too Large" });
        return;
      }
      chunks.push(bytes);
    };

    const onEnd = () => {
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      finish({ ok: true, bytes: combined });
    };

    const onError = () => {
      finish({ ok: false, status: 400, error: "Request body error" });
    };

    const onClose = () => {
      if (!req.complete) {
        finish({ ok: false, status: 400, error: "Request body aborted" });
      }
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

/** A web-standard Request from a Node one, refusing bad hosts, targets and oversized bodies. */
export async function nodeRequestToWebRequest(
  req: IncomingMessage,
  fallbackOrigin: string,
  appUrl: string,
): Promise<NodeRequestConversion> {
  const rawUrl = req.url ?? "/";
  if (
    !rawUrl.startsWith("/") ||
    rawUrl.startsWith("//") ||
    rawUrl.startsWith("/\\")
  ) {
    return { ok: false, status: 400, error: "Invalid request target" };
  }

  const rawHost = req.headers.host;
  if (rawHost !== undefined && isInvalidHostHeader(rawHost)) {
    return { ok: false, status: 400, error: "Invalid Host header" };
  }

  const protocol = resolveRequestProtocol(req, appUrl);
  let url: URL;
  try {
    const origin =
      rawHost !== undefined ? `${protocol}//${rawHost}` : fallbackOrigin;
    const expectedOrigin = new URL(origin).origin;
    url = new URL(rawUrl, origin);
    if (url.origin !== expectedOrigin) {
      return { ok: false, status: 400, error: "Invalid request target" };
    }
  } catch {
    return { ok: false, status: 400, error: "Invalid Host header" };
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      headers.set(key, value.join(key.toLowerCase() === "cookie" ? "; " : ", "));
    } else {
      headers.set(key, value);
    }
  }

  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return { ok: true, request: new Request(url, { method, headers }) };
  }

  const maxBodyBytes = maxBodyBytesForPath(url.pathname);
  const rawLength = req.headers["content-length"];
  const lengthHeader = Arr.isArray(rawLength) ? rawLength[0] : rawLength;
  if (lengthHeader !== undefined) {
    const trimmed = lengthHeader.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, status: 400, error: "Invalid Content-Length header" };
    }
    if (Number(trimmed) > maxBodyBytes) {
      return { ok: false, status: 413, error: "Payload Too Large" };
    }
  }

  const bodyResult = await readBoundedNodeBody(req, maxBodyBytes);
  if (!bodyResult.ok) {
    return bodyResult;
  }

  return {
    ok: true,
    request: new Request(url, {
      method,
      headers,
      ...(bodyResult.bytes.byteLength > 0 ? { body: bodyResult.bytes } : {}),
    }),
  };
}

export interface NodeWritableResponse {
  statusCode: number;
  statusMessage: string;
  readonly headersSent?: boolean;
  readonly destroyed: boolean;
  readonly writableEnded: boolean;
  setHeader: (name: string, value: string | readonly string[]) => void;
  write: (chunk: Uint8Array) => boolean;
  end: () => void;
  once: (event: string, listener: () => void) => void;
  off: (event: string, listener: () => void) => void;
}

function waitForDrainOrClose(res: NodeWritableResponse): Promise<boolean> {
  if (res.destroyed || res.writableEnded) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolveWait) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onStop);
      res.off("error", onStop);
    };
    const onDrain = () => {
      cleanup();
      resolveWait(true);
    };
    const onStop = () => {
      cleanup();
      resolveWait(false);
    };
    res.once("drain", onDrain);
    res.once("close", onStop);
    res.once("error", onStop);
  });
}

export async function writeWebResponseToNode(
  response: Response,
  res: NodeWritableResponse,
  method: string,
): Promise<void> {
  if (res.headersSent || res.destroyed || res.writableEnded) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  res.statusCode = response.status;
  if (response.statusText) {
    res.statusMessage = response.statusText;
  }
  const setCookies = response.headers.getSetCookie();
  for (const [key, value] of response.headers.entries()) {
    if (key.toLowerCase() === "set-cookie") continue;
    res.setHeader(key, value);
  }
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
  if (method === "HEAD" || response.body === null) {
    if (response.body !== null) {
      await response.body.cancel().catch(() => {});
    }
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
    return;
  }
  const reader = response.body.getReader();
  let streamDone = false;
  try {
    while (true) {
      if (res.destroyed || res.writableEnded) {
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (res.destroyed || res.writableEnded) {
        break;
      }
      if (value && value.byteLength > 0 && !res.write(value)) {
        const canContinue = await waitForDrainOrClose(res);
        if (!canContinue) {
          break;
        }
      }
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}
