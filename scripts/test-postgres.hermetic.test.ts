import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { createDatabases } from "./test-postgres";

const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8" }).trim();

it("removes its own server together with the volume that holds its data", async () => {
  vi.stubEnv("TEST_POSTGRES_ADMIN_URL", undefined);
  const { urls, dispose } = await createDatabases();
  const { port } = new URL(urls.CONTROL_DB);
  const [server = ""] = docker("ps", "--format", "{{.Names}} {{.Ports}}")
    .split("\n")
    .filter((line) => line.includes(`:${port}->`))
    .map((line) => line.split(" ")[0]);
  const volume = docker("inspect", "--format", "{{(index .Mounts 0).Name}}", server);

  await dispose();
  expect(docker("ps", "--all", "--quiet", "--filter", `name=${server}`)).toBe("");
  expect(docker("volume", "ls", "--quiet", "--filter", `name=${volume}`)).toBe("");
});
