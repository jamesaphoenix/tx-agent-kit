import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  writeFile,
  rename,
  realpath,
  readdir,
  open,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { lock } from "proper-lockfile";
import { Option, Schema } from "effect";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import {
  WorktreeContextSchema,
  type WorktreeContext,
} from "@tx-agent-kit/local-runtime/state";
import {
  DEFAULT_API_PORT,
  DEFAULT_DEVTOOLS_MCP_PORT,
  DEFAULT_DISPATCHER_PORT,
  DEFAULT_WEB_PORT,
  availablePortPromise as availablePort,
} from "@tx-agent-kit/local-runtime";
const exec = promisify(execFile);
export type { WorktreeContext };
const decodeWorktreeContext = Schema.decodeOption(
  Schema.fromJsonString(WorktreeContextSchema),
);
const parseJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));
const decodeRegisteredContext = Schema.decodeUnknownOption(WorktreeContextSchema);
export async function repositoryIdentity(root: string) {
  root = await realpath(root);
  const common = (
    await exec("git", [
      "-C",
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ])
  ).stdout.trim();
  const primary = await realpath(dirname(common));
  const project = createHash("sha256")
    .update(primary)
    .digest("hex")
    .slice(0, 12);
  return { root, primary, project, shared: join(primary, "state/shared") };
}
export async function atomicJson(path: string, value: object) {
  const temporary = `${path}.${Buffer.from(randomBytes(6)).toString("hex")}.tmp`;
  await writeFile(temporary, JSON.stringify(value) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  await rename(temporary, path);
}
export async function readWorktreeContext(
  root: string,
): Promise<WorktreeContext | undefined> {
  const identity = await repositoryIdentity(root);
  let text: string;
  try {
    text = await readFile(join(identity.root, "state/worktree.json"), "utf8");
  } catch (error) {
    if (causeCode(error) === "ENOENT") return;
    throw error;
  }
  // The schema fixes the version and the shape; ownership is checked against this checkout.
  const value = Option.getOrUndefined(decodeWorktreeContext(text));
  if (
    value === undefined ||
    value.root !== identity.root ||
    value.primary !== identity.primary ||
    value.project !== identity.project ||
    !/^[a-f0-9]{24}$/.test(value.id) ||
    value.schema !== `wt_${value.id}` ||
    value.prefix !== `tx-${identity.project}-${value.id}` ||
    !/^[a-f0-9]{64}$/.test(value.token) ||
    Object.values(value.ports).some((port) => port !== undefined && (port < 1024 || port > 65535))
  )
    throw new Error(
      "Invalid worktree resource ownership; do not copy state between checkouts",
    );
  return value;
}
export async function withSharedLock<A>(
  root: string,
  name: string,
  action: (
    identity: Awaited<ReturnType<typeof repositoryIdentity>>,
  ) => Promise<A>,
) {
  const identity = await repositoryIdentity(root);
  await mkdir(identity.shared, { recursive: true, mode: 0o700 });
  const target = join(identity.shared, `${name}.guard`);
  const handle = await open(target, "a", 0o600);
  await handle.close();
  const release = await lock(target, {
    realpath: false,
    retries: { retries: 120, minTimeout: 100, maxTimeout: 500 },
    stale: 30000,
  });
  try {
    return await action(identity);
  } finally {
    await release();
  }
}
export async function registeredContexts(root: string) {
  const { shared } = await repositoryIdentity(root);
  const values: WorktreeContext[] = [];
  for (const file of await readdir(join(shared, "worktrees")).catch(() => [])) {
    if (!/^[a-f0-9]{24}\.json$/.test(file)) continue;
    // Unreadable JSON still throws; a parsed entry of the wrong shape owns nothing.
    const registered = decodeRegisteredContext(
      parseJson(await readFile(join(shared, "worktrees", file), "utf8")),
    );
    if (Option.isNone(registered)) continue;
    const value = registered.value;
    // A copied/tampered registry must never grant access to another resource prefix.
    const actual = await readWorktreeContext(value.root).catch(() => undefined);
    if (actual?.id === value.id && actual.token === value.token)
      values.push(actual);
  }
  return values;
}
export async function ensureWorktreeContext(
  root: string,
): Promise<WorktreeContext> {
  await assertWorktreeAvailable(root);
  return withSharedLock(root, "registry", async (identity) => {
    await assertWorktreeAvailable(root);
    const registry = join(identity.shared, "worktrees");
    await mkdir(registry, { recursive: true, mode: 0o700 });
    let value = await readWorktreeContext(root);
    const used = new Set(
      (await registeredContexts(root)).flatMap((context) =>
        Object.values(context.ports).filter(
          (port): port is number => typeof port === "number",
        ),
      ),
    );
    const allocate = async (preferred: number) => {
      let candidate = preferred;
      while (used.has(candidate)) candidate++;
      let port = await availablePort(candidate);
      while (used.has(port)) port = await availablePort(0);
      used.add(port);
      return port;
    };
    if (!value) {
      const id = Buffer.from(randomBytes(12)).toString("hex");
      value = {
        version: 1,
        id,
        project: identity.project,
        root: identity.root,
        primary: identity.primary,
        prefix: `tx-${identity.project}-${id}`,
        schema: `wt_${id}`,
        token: Buffer.from(randomBytes(32)).toString("hex"),
        ports: {
          api: await allocate(DEFAULT_API_PORT),
          web: await allocate(DEFAULT_WEB_PORT),
          dispatcher: await allocate(DEFAULT_DISPATCHER_PORT),
          devtoolsMcp: await allocate(DEFAULT_DEVTOOLS_MCP_PORT),
        },
      };
      await mkdir(join(identity.root, "state"), {
        recursive: true,
        mode: 0o700,
      });
      await atomicJson(join(identity.root, "state/worktree.json"), value);
    } else if (value.ports.devtoolsMcp === undefined) {
      used.add(value.ports.api);
      used.add(value.ports.web);
      used.add(value.ports.dispatcher);
      value = {
        ...value,
        ports: {
          ...value.ports,
          devtoolsMcp: await allocate(DEFAULT_DEVTOOLS_MCP_PORT),
        },
      };
      await atomicJson(join(identity.root, "state/worktree.json"), value);
    }
    await atomicJson(join(registry, `${value.id}.json`), value);
    return value;
  });
}
export const publicWorktreeContext = (context: WorktreeContext) => ({
  id: context.id,
  prefix: context.prefix,
  schema: context.schema,
  ports: context.ports,
});

export async function assertWorktreeAvailable(root: string) {
  try {
    await access(join(root, "state/removing.json"));
  } catch (error) {
    if (causeCode(error) === "ENOENT") return;
    throw error;
  }
  throw new Error(
    "This worktree is being removed; finish or retry removal before starting it",
  );
}
