import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const decodeServices = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ services: Schema.JsonObject })),
);

/** Every character that a template, a shell or an env file could read as its own. */
const secret = `first # $HOME \${HOME} "double" 'single' \`back\` C:\\new = %24 last `;

let folder = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "compose-"));
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe.each(["staging", "prod"])("docker-compose.%s.yml", (environment) => {
  // It stands in for the image of the API and the worker.
  const image = "postgres:17-alpine";
  const compose = (...args: readonly string[]) =>
    exec(
      "docker",
      [
        "compose",
        `--project-name=${basename(folder).toLowerCase()}`,
        `--file=docker-compose.${environment}.yml`,
        ...args,
      ],
      {
        env: {
          ...process.env,
          DEPLOY_ENV_FILE: join(folder, "rendered.env"),
          API_IMAGE: image,
          WORKER_IMAGE: image,
        },
      },
    );
  const run = (...args: readonly string[]) =>
    compose("run", "--rm", "--no-deps", "--no-TTY", ...args);

  beforeAll(async () => {
    const template = await readFile(`deploy/env/${environment}.env.template`, "utf8");
    await writeFile(
      join(folder, "rendered.env"),
      template.replace(/^AUTH_SECRET=.*/m, () => `AUTH_SECRET=${secret}`),
    );
  });

  afterAll(() => compose("down"));

  it("requires no variable that the deployment guide does not name", async () => {
    const file = await readFile(`docker-compose.${environment}.yml`, "utf8");
    const guide = await readFile("docs/DEPLOYMENT.md", "utf8");
    const required = Array.from(file.matchAll(/\$\{(\w+):\?/g), ([, name]) => name);
    expect(required).not.toEqual([]);
    expect(required.filter((name) => !guide.includes(`\`${name}\``))).toEqual([]);
  });

  it.each(["api", "worker"])(
    "gives the %s a secret exactly as it was rendered",
    async (service) => {
      const { stdout } = await run("--entrypoint=printenv", service, "AUTH_SECRET");
      expect(stdout).toBe(`${secret}\n`);
    },
  );

  it("starts the API and the worker without waiting for telemetry", async () => {
    const { stdout } = await compose("config", "--format=json", "api", "worker");
    // These two, and everything they depend on.
    expect(Object.keys(decodeServices(stdout).services)).toEqual(["api", "worker"]);
  });

  it.each(["gcp", "oss"])("gives the collector %s settings that it accepts", async (backend) => {
    const settings = `/etc/otel-collector/otel-collector.${backend}.yaml`;
    await run("otel-collector", "validate", `--config=${settings}`);
  });
});
