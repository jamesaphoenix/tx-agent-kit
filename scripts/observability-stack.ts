import { execFile } from "node:child_process";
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

export async function observabilityStack() {
  const project = `tx-otel-${process.pid}-${Date.now()}`;
  const args = [
    "compose",
    "-p",
    project,
    "-f",
    "docker-compose.yml",
    "--profile",
    "infra",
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
  const close = () => command(["down", "--volumes", "--remove-orphans"]);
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
    const stopAt = Date.now() + 60000;
    for (;;) {
      try {
        if (
          (await fetch(urls.health)).ok &&
          (await fetch(`${urls.loki}/ready`)).ok &&
          (await fetch(`${urls.prometheus}/-/ready`)).ok
        )
          break;
      } catch {
        /* Wait until all containers report ready. */
      }
      if (Date.now() > stopAt)
        throw new Error("Observability stack did not become healthy");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { urls, close, command };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}
