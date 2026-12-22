import { Array as Arr } from "effect";
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { MAX_MCP_BODY_BYTES, createMcpFetchHandler } from "./fetch-handler";
import type { McpEnv } from "./server";
import { shutdownTimeoutMs } from "./shutdown";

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

async function nodeRequestToWebRequest(
  req: IncomingMessage,
  fallbackOrigin: string,
  maxBodyBytes: number,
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

  let url: URL;
  try {
    const origin = rawHost !== undefined ? `http://${rawHost}` : fallbackOrigin;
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

function waitForDrainOrClose(res: ServerResponse): Promise<boolean> {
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

async function writeWebResponseToNode(
  response: Response,
  res: ServerResponse,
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

export interface McpHttpServerHandle {
  readonly server: HttpServer;
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

/** Start the Streamable HTTP MCP server on Node's `node:http`. Pass `port: 0` for tests. */
export async function startMcpHttpServer(
  env: McpEnv,
  options?: { readonly port?: number; readonly host?: string },
): Promise<McpHttpServerHandle> {
  const host = options?.host ?? "127.0.0.1";
  const requestedPort = options?.port ?? 4001;
  let boundOrigin = `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${requestedPort}`;
  const handler = createMcpFetchHandler(env);

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const converted = await nodeRequestToWebRequest(
          req,
          boundOrigin,
          MAX_MCP_BODY_BYTES,
        );
        if (!converted.ok) {
          if (converted.status === 413) {
            req.pause();
          }
          if (!res.headersSent) {
            res.writeHead(converted.status, {
              "content-type": "application/json",
              ...(converted.status === 413 ? { connection: "close" } : {}),
            });
          }
          if (!res.writableEnded && !res.destroyed) {
            res.end(JSON.stringify({ error: converted.error }), () => {
              if (converted.status === 413) {
                req.socket?.end();
                const timer = setTimeout(() => {
                  req.destroy();
                }, 50);
                timer.unref?.();
              }
            });
          } else if (converted.status === 413) {
            req.destroy();
          }
          return;
        }
        const webResponse = await handler(converted.request);
        await writeWebResponseToNode(
          webResponse,
          res,
          (req.method ?? "GET").toUpperCase(),
        );
      } catch (error) {
        console.error("Unhandled MCP HTTP server error", error);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end(JSON.stringify({ error: "MCP request failed" }));
        }
      }
    })();
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 65_000;

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : requestedPort;
  const connectHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  boundOrigin = `http://${connectHost}:${port}`;

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    const timeoutMs = shutdownTimeoutMs();
    closePromise = new Promise<void>((resolveClose, rejectClose) => {
      const forceTimer = setTimeout(() => {
        server.closeAllConnections?.();
      }, timeoutMs);
      forceTimer.unref?.();
      server.close((error) => {
        clearTimeout(forceTimer);
        if (error) rejectClose(error);
        else resolveClose();
      });
      server.closeIdleConnections?.();
    });
    return closePromise;
  };

  return {
    server,
    port,
    host,
    url: boundOrigin,
    close,
  };
}
