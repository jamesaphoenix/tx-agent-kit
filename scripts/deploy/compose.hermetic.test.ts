import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const exec = promisify(execFile);

/** Every character that a template, a shell or an env file could read as its own. */
const secret = `first # $HOME \${HOME} "double" 'single' \`back\` C:\\new = %24 last `;

let folder = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "compose-"));
  await writeFile(join(folder, "rendered.env"), `AUTH_SECRET=${secret}\n`);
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
});
