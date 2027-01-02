import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { project } from "../../project.config";

const exec = promisify(execFile);
const decodeConfig = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      services: Schema.Record(
        Schema.String,
        Schema.Struct({ environment: Schema.Record(Schema.String, Schema.String) }),
      ),
    }),
  ),
);

/** Every character that a template, a shell or an env file could read as its own. */
const secret = `first # $HOME \${HOME} "double" 'single' \`back\` C:\\new = %24 last `;

let folder = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "compose-"));
});

afterAll(() => rm(folder, { recursive: true, force: true }));

describe.each(["staging", "prod"])("docker-compose.deploy.yml for %s", (environment) => {
  // It stands in for the image of the API and the worker.
  const image = "postgres:17-alpine";
  const compose = (...args: readonly string[]) =>
    exec("docker", ["compose", "--file=docker-compose.deploy.yml", ...args], {
      env: {
        ...process.env,
        TARGET_ENV: environment,
        DEPLOY_ENV_FILE: join(folder, "rendered.env"),
        API_IMAGE: image,
        WORKER_IMAGE: image,
        RELEASE_COMMIT: "abc1234",
      },
    });
  const readConfig = async (...services: readonly string[]) =>
    decodeConfig((await compose("config", "--format=json", ...services)).stdout);
  /** Not under the name of a deployment, because one can run on this machine. */
  const ownName = () => `--project-name=${basename(folder).toLowerCase()}`;
  const run = (...args: readonly string[]) =>
    compose(ownName(), "run", "--rm", "--no-deps", "--no-TTY", ...args);

  beforeAll(async () => {
    const template = await readFile(`deploy/env/${environment}.env.template`, "utf8");
    await writeFile(
      join(folder, "rendered.env"),
      template.replace(/^AUTH_SECRET=.*/m, () => `AUTH_SECRET=${secret}`),
    );
  });

  afterAll(() => compose(ownName(), "down"));

  it("requires no variable that the command in the deployment guide does not set", async () => {
    const file = await readFile("docker-compose.deploy.yml", "utf8");
    const guide = await readFile("docs/DEPLOYMENT.md", "utf8");
    const required = Array.from(file.matchAll(/\$\{(\w+):\?/g), ([, name]) => name);
    expect(required).not.toEqual([]);
    expect(required.filter((name) => !guide.includes(`${name}=`))).toEqual([]);
  });

  it("has a name of its own, by which the collector knows its containers", async () => {
    const { name, services } = await readConfig();
    expect(name).toBe(`${project.slug}-${environment}`);
    expect(services["otel-collector"].environment.OTEL_DOCKERSTATS_PROJECT).toBe(name);
  });

  it.each(["api", "worker"])(
    "gives the %s a secret exactly as it was rendered",
    async (service) => {
      const { stdout } = await run("--entrypoint=printenv", service, "AUTH_SECRET");
      expect(stdout).toBe(`${secret}\n`);
    },
  );

  it("starts the API and the worker without waiting for telemetry", async () => {
    const { services } = await readConfig("api", "worker");
    // These two, and everything they depend on.
    expect(Object.keys(services)).toEqual(["api", "worker"]);
  });

  it.each(["gcp", "oss"])("gives the collector %s settings that it accepts", async (backend) => {
    const settings = `/etc/otel-collector/otel-collector.${backend}.yaml`;
    await expect(
      run("otel-collector", "validate", `--config=${settings}`),
    ).resolves.toBeDefined();
  });
});
