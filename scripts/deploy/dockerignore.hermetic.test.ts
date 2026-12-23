import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";

const local = [
  ".env",
  ".env.staging",
  "state/worktree.json",
  "apps/api/.env",
  "apps/api/.dev.vars",
  "apps/web/.env.local",
  "elsewhere/worktree/state/worktree.json",
];
const committed = ["apps/api/src/index.ts", "deploy/env/staging.env.template"];

let folder = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "dockerignore-"));
  await copyFile(".dockerignore", join(folder, ".dockerignore"));
  await writeFile(join(folder, "Dockerfile"), "FROM scratch\nCOPY . /\n");
  for (const file of [...local, ...committed]) {
    await mkdir(join(folder, dirname(file)), { recursive: true });
    await writeFile(join(folder, file), "");
  }
});

afterAll(() => rm(folder, { recursive: true, force: true }));

it("keeps local logins and secrets out of an image, whatever folder they are in", async () => {
  const image = join(folder, "image");
  await promisify(execFile)("docker", ["build", `--output=${image}`, folder]);
  const copied = await readdir(image, { recursive: true });
  expect(copied).toEqual(expect.arrayContaining(committed));
  expect(copied.filter((file) => local.includes(file))).toEqual([]);
});
