import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { AppEnv, Variables } from "@tx-agent-kit/runtime";
import { Effect, Layer, Option } from "effect";
import {
  Headers,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { createServer } from "node:http";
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

  const answer = Effect.gen(function* () {
    const received = yield* HttpServerRequest.HttpServerRequest;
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

  return HttpServer.serve(answer).pipe(
    Layer.provideMerge(
      NodeHttpServer.layerServer(() => server, {
        ...address,
        // This is how long a connection that sends nothing holds up a stop.
        gracefulShutdownTimeout: "10 seconds",
      }),
    ),
  );
};
