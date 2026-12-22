// Runs the API, which also serves the web app. SIGINT and SIGTERM stop it after the open requests.
import { runProcess } from "@tx-agent-kit/runtime/process";
import { Layer } from "effect";
import { HttpServer } from "effect/http";
import { apiServer, readListenAddress } from "./server";

runProcess("api", (env) => [
  Layer.launch(HttpServer.withLogAddress(apiServer(env, readListenAddress()))),
]);
