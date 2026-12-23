import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);

const STACK_SERVICES = [
  "otel-collector",
  "jaeger",
  "prometheus",
  "loki",
] as const;

export function parseComposePortUrl(
  stdout: string,
  service: string,
  containerPort: number,
): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const ipv4Line = lines.find((entry) =>
    /^(?:\d{1,3}(?:\.\d{1,3}){3}):\d+$/.test(entry),
  );
  const selected = ipv4Line ?? lines[0] ?? "";
  const normalized = selected.replace(/^(?:0\.0\.0\.0|\[::\]):/, "127.0.0.1:");
  const portMatch = /:(\d+)$/.exec(normalized);
  const portNumber = portMatch ? Number(portMatch[1]) : NaN;
  if (
    !normalized ||
    !portMatch ||
    !Number.isInteger(portNumber) ||
    portNumber <= 0 ||
    portNumber > 65535
  ) {
    throw new Error(
      `Unable to resolve published host port for ${service}:${containerPort}`,
    );
  }
  return `http://${normalized}`;
}

/** Waits until a service says that it is ready. */
export const untilReady = async (url: string, stopAt: number) => {
  while (true) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      if (Date.now() > stopAt) throw new Error(`${url} is not ready`, { cause: error });
    }
    await sleep(500);
  }
};

export async function observabilityStack() {
  const project = `tx-otel-${process.pid}-${Date.now()}`;
  const args = [
    "compose",
    "-p",
    project,
    "-f",
    "docker-compose.yml",
  ];
  const env = {
    ...process.env,
    // Bind ephemeral loopback ports so isolated test runs never collide with local infra.
    OTEL_GRPC_PORT: "0",
    OTEL_HTTP_PORT: "0",
    OTEL_METRICS_PORT: "0",
    OTEL_HEALTH_PORT: "0",
    JAEGER_UI_PORT: "0",
    JAEGER_OTLP_GRPC_PORT: "0",
    JAEGER_OTLP_HTTP_PORT: "0",
    PROMETHEUS_PORT: "0",
    LOKI_HOST_PORT: "0",
  };
  const command = (more: string[]) =>
    exec("docker", [...args, ...more], { env, maxBuffer: 1024 * 1024 * 8 });
  const close = () =>
    command(["down", "--volumes", "--remove-orphans"]).catch((error: Error) =>
      console.warn("The observability stack was not removed", error),
    );
  try {
    await command(["up", "-d", ...STACK_SERVICES]);
    const port = async (service: string, containerPort: number) => {
      const result = await command(["port", service, String(containerPort)]);
      return parseComposePortUrl(result.stdout, service, containerPort);
    };
    const urls = {
      collector: await port("otel-collector", 4318),
      health: `${await port("otel-collector", 13133)}/health/status`,
      prometheus: await port("prometheus", 9090),
      jaeger: await port("jaeger", 16686),
      loki: await port("loki", 3100),
    };
    const stopAt = Date.now() + 60_000;
    for (const url of [urls.health, `${urls.loki}/ready`, `${urls.prometheus}/-/ready`])
      await untilReady(url, stopAt);
    return { urls, close, command };
  } catch (error) {
    await close();
    throw error;
  }
}
