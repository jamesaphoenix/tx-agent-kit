import { openNodeAppEnv } from "@tx-agent-kit/runtime";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  readProcessDatabaseUrls,
  readProcessOverrides,
  resolveApiListenConfig,
} from "./configuration";
import { startApiServer } from "./server";

async function runCli(): Promise<void> {
  const { port, host } = resolveApiListenConfig();
  const opened = openNodeAppEnv({
    urls: readProcessDatabaseUrls(),
    overrides: readProcessOverrides(port, host),
  });

  const handle = await startApiServer(opened.env, { port, host });
  console.info(
    `API server listening on ${handle.url} (host=${handle.host}, port=${handle.port}, env=${opened.env.ENVIRONMENT})`,
  );

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.info(`Received ${signal}; shutting down API server...`);
    try {
      await handle.close();
    } finally {
      await opened.dispose();
    }
    process.exit(0);
  };

  const onSignal = (signal: string) => {
    void shutdown(signal).catch((error) => {
      console.error(`Error shutting down API server on ${signal}`, error);
      process.exit(1);
    });
  };

  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  void runCli().catch((error) => {
    console.error("Failed to start API server", error);
    process.exit(1);
  });
}
