import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import type { AppEnv, Variables } from "@tx-agent-kit/runtime";
import { Effect, Layer, Option } from "effect";
import {
  Headers,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { createApiFetchHandler } from "./router";

export interface ListenAddress {
  readonly port: number;
  readonly host: string;
}

/** Hosting platforms choose the port with PORT; HOST limits the server to one network interface. */
export const readListenAddress = (
  variables: Variables = process.env,
): ListenAddress => {
  const port = Number(variables.PORT || 4000);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`PORT is not a port number: ${variables.PORT}`);
  return { port, host: variables.HOST || "0.0.0.0" };
};

/**
 * Answers HTTP requests until its scope closes. It then takes no new ones and finishes the open
 * ones. Port 0 picks a free port.
 */
export const apiServer = (env: AppEnv, address: ListenAddress) => {
  const handle = createApiFetchHandler(env);
  const { host, protocol } = new URL(env.APP_URL);
  const server = createServer({
    headersTimeout: 15_000,
    requestTimeout: 60_000,
    // Longer than the minute after which load balancers drop an idle connection.
    keepAliveTimeout: 65_000,
  });
  /** The connections that have not brought a request yet. */
  const unused = new Set<Socket>();
  server.on("connection", (socket) => {
    unused.add(socket);
    socket.once("close", () => unused.delete(socket));
  });

  const answer = Effect.gen(function* () {
    const received = yield* HttpServerRequest.HttpServerRequest;
    unused.delete(NodeHttpServerRequest.toIncomingMessage(received).socket);
    // The address of a request starts with ours. A caller could otherwise change it, path included,
    // with a made-up Host header.
    const request = yield* HttpServerRequest.toWeb(
      received.modify({
        headers: Headers.set(received.headers, "host", host),
        protocol: protocol === "https:" ? "https" : "http",
      }),
    );
    const response = HttpServerResponse.fromWeb(
      yield* Effect.promise(() =>
        handle(request, {
          remoteAddress: Option.getOrUndefined(received.remoteAddress),
        }),
      ),
    );
    // A stopping server would wait for another request on this connection.
    return server.listening
      ? response
      : HttpServerResponse.setHeader(response, "connection", "close");
  });

  // A stop would wait for these too. They get a second, as a request may already be on its way.
  const closeUnused = Effect.sync(() => {
    for (const socket of unused) socket.destroy();
  }).pipe(Effect.delay("1 second"), Effect.forkDetach);

  return HttpServer.serve(answer).pipe(
    Layer.merge(Layer.effectDiscard(Effect.addFinalizer(() => closeUnused))),
    Layer.provideMerge(
      NodeHttpServer.layerServer(() => server, {
        ...address,
        // What an open request gets when the server stops. The process ends itself after a minute.
        gracefulShutdownTimeout: "55 seconds",
      }),
    ),
  );
};
