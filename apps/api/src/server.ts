import type { AppEnv } from "@tx-agent-kit/runtime";
import { createServer, type Server } from "node:http";
import { nodeRequestToWebRequest, writeWebResponseToNode } from "./node-http";
import { createApiFetchHandler } from "./router";

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface ApiServerHandle {
  readonly server: Server;
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

function shutdownTimeoutMs(): number {
  const raw = Number(
    process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SHUTDOWN_TIMEOUT_MS;
}

export interface ListenAddress {
  readonly port: number;
  readonly host: string;
}

/** Hosting platforms choose the port with PORT; HOST limits the server to one network interface. */
export const readListenAddress = (
  variables: Readonly<Record<string, string | undefined>> = process.env,
): ListenAddress => {
  const port = Number(variables.PORT || 4000);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`PORT is not a port number: ${variables.PORT}`);
  return { port, host: variables.HOST || "0.0.0.0" };
};

/** Start the Node.js HTTP API server. Pass `port: 0` for an ephemeral port in tests. */
export async function startApiServer(
  env: AppEnv,
  { port: requestedPort, host }: ListenAddress,
): Promise<ApiServerHandle> {
  let boundOrigin = `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${requestedPort}`;
  const handler = createApiFetchHandler(env);

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const converted = await nodeRequestToWebRequest(
          req,
          boundOrigin,
          env.APP_URL,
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
        const webResponse = await handler(converted.request, {
          remoteAddress: req.socket.remoteAddress,
        });
        await writeWebResponseToNode(
          webResponse,
          res,
          (req.method ?? "GET").toUpperCase(),
        );
      } catch (error) {
        console.error("Unhandled HTTP server error", error);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end(
            JSON.stringify({
              code: "unavailable",
              message: "The service is temporarily unavailable.",
            }),
          );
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
