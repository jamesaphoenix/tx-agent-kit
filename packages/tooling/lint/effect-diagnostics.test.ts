import { afterAll, beforeAll, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
const root = resolve(import.meta.dirname, "../../..");
const require = createRequire(import.meta.url);
const cli = require.resolve("@effect/language-service/cli.js");
const tsc = require.resolve("typescript/lib/tsc.js");
const tsserver = require.resolve("typescript/lib/tsserver.js");
let fixture: string;
let input: string;
let config: string;
beforeAll(async () => {
  await mkdir(join(root, "state"), { recursive: true });
  fixture = await mkdtemp(join(root, "state/effect-diagnostics-"));
  input = join(fixture, "input.ts");
  config = join(fixture, "tsconfig.json");
  await writeFile(
    config,
    JSON.stringify({
      extends: join(root, "tsconfig.json"),
      compilerOptions: { types: [] },
      include: ["input.ts"],
    }),
  );
  await writeFile(
    input,
    'import { Effect } from "effect";\nEffect.succeed("unexecuted");\n',
  );
});
afterAll(() => rm(fixture, { recursive: true, force: true }));
it("enforces only diagnostics supported by the installed plugin for Effect 4", async () => {
  const current = JSON.parse(
    await readFile(join(root, "tsconfig.json"), "utf8"),
  ) as {
    compilerOptions: {
      plugins: {
        name: string;
        diagnostics: boolean;
        diagnosticSeverity: Record<string, string>;
      }[];
    };
  };
  const plugin = current.compilerOptions.plugins.find(
    (p) => p.name === "@effect/language-service",
  )!;
  expect(plugin.diagnostics).toBe(true);
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  expect(manifest.scripts.lint).toContain("pnpm lint:effect");
  expect(manifest.scripts["lint:effect"]).toContain("--strict");
  expect(manifest.scripts["lint:effect"]).toContain("--max-old-space-size=4096");
  expect(manifest.scripts["lint:effect"]).toContain("--project tsconfig.json");
  const workflowsDir = join(root, ".github/workflows");
  if (existsSync(workflowsDir)) {
    const workflowFiles = (await readdir(workflowsDir)).filter(
      (name) => name.endsWith(".yml") || name.endsWith(".yaml"),
    );
    if (workflowFiles.length > 0) {
      const contents = await Promise.all(
        workflowFiles.map((name) => readFile(join(workflowsDir, name), "utf8")),
      );
      expect(
        contents.some((text) => /\brun:\s*pnpm (?:lint|verify)\b/.test(text)),
        "A GitHub Actions workflow must run pnpm lint or pnpm verify",
      ).toBe(true);
    }
  }
  const readme = await readFile(
    require.resolve("@effect/language-service/README.md"),
    "utf8",
  );
  const supported = new Set(
    [...readme.matchAll(/<tr><td><code>([^<]+)<\/code><\/td>(.*?)<\/tr>/g)]
      .filter((match) => match[2].endsWith("<td>✓</td>"))
      .map((match) => match[1]),
  );
  for (const [name, severity] of Object.entries(plugin.diagnosticSeverity)) {
    if (severity !== "off")
      expect(supported.has(name), `${name} must support v4`).toBe(true);
  }
  for (const name of [
    "floatingEffect",
    "anyUnknownInErrorContext",
    "unsafeEffectTypeAssertion",
    "missingEffectContext",
    "missingEffectError",
    "missingLayerContext",
    "outdatedApi",
    "lazyPromiseInEffectSync",
    "layerMergeAllWithDependencies",
    "extendsNativeError",
    "instanceOfSchema",
    "deterministicKeys",
    "strictEffectProvide",
    "nestedEffectGenYield",
    "unnecessaryFailYieldableError",
    "redundantSchemaTagIdentifier",
    "schemaStructWithTag",
    "globalConsoleInEffect",
  ])
    expect(plugin.diagnosticSeverity[name]).toBe("error");
});
it("fails CI for a floating Effect that ordinary TypeScript accepts, and accepts the corrected program", async () => {
  const ordinary = spawnSync(
    process.execPath,
    [tsc, "--project", config, "--noEmit"],
    { cwd: root, encoding: "utf8", timeout: 30000 },
  );
  expect(ordinary.status, ordinary.stderr || ordinary.stdout).toBe(0);
  const bad = spawnSync(
    process.execPath,
    [
      cli,
      "diagnostics",
      "--project",
      config,
      "--format",
      "json",
      "--strict",
      "--severity",
      "error,warning",
    ],
    { cwd: root, encoding: "utf8", timeout: 30000 },
  );
  expect(bad.status, bad.stderr || bad.stdout).toBe(1);
  const report = JSON.parse(bad.stdout) as {
    diagnostics: { name: string; severity: string }[];
    summary: { filesChecked: number; errors: number };
  };
  expect(report.summary.filesChecked).toBe(1);
  expect(report.summary.errors).toBe(1);
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({ name: "floatingEffect", severity: "error" }),
  );
  const corrected = join(fixture, "corrected");
  await mkdir(corrected);
  await writeFile(
    join(corrected, "tsconfig.json"),
    JSON.stringify({ extends: config, include: ["input.ts"] }),
  );
  await writeFile(
    join(corrected, "input.ts"),
    'import { Effect } from "effect";\nexport const program = Effect.succeed("used");\n',
  );
  const good = spawnSync(
    process.execPath,
    [
      cli,
      "diagnostics",
      "--project",
      join(corrected, "tsconfig.json"),
      "--format",
      "json",
      "--strict",
      "--severity",
      "error,warning",
    ],
    { cwd: root, encoding: "utf8", timeout: 30000 },
  );
  expect(good.status, good.stderr || good.stdout).toBe(0);
  const correctedReport = JSON.parse(good.stdout) as {
    summary: { filesChecked: number; errors: number; warnings: number };
  };
  expect(correctedReport.summary).toMatchObject({
    filesChecked: 1,
    errors: 0,
    warnings: 0,
  });
}, 90000);
interface ServerMessage {
  type: string;
  request_seq?: number;
  command?: string;
  success?: boolean;
  body?: { code: number; text: string }[];
  message?: string;
}
it("loads the real tsserver plugin and reports the same floating Effect in editors", async () => {
  const server = spawn(
    process.execPath,
    [tsserver, "--allowLocalPluginLoads", "--useInferredProjectPerProjectRoot"],
    { cwd: root, stdio: ["pipe", "pipe", "pipe"] },
  );
  const closed = new Promise<void>((resolve) =>
    server.once("close", () => resolve()),
  );
  let pending = Buffer.alloc(0),
    sequence = 0,
    stderr = "";
  const requests = new Map<
    number,
    {
      resolve: (message: ServerMessage) => void;
      reject: (error: Error) => void;
    }
  >();
  server.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const rejectAll = (error: Error) => {
    for (const request of requests.values()) request.reject(error);
    requests.clear();
  };
  server.on("error", rejectAll);
  server.on("exit", (code) =>
    rejectAll(new Error(`tsserver exited ${code}: ${stderr}`)),
  );
  server.stdout.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (true) {
      const boundary = pending.indexOf("\r\n\r\n");
      if (boundary < 0) return;
      const length = Number(
        /Content-Length:\s*(\d+)/i.exec(
          pending.subarray(0, boundary).toString(),
        )?.[1],
      );
      if (!Number.isFinite(length)) {
        rejectAll(new Error("Invalid tsserver response framing"));
        return;
      }
      const end = boundary + 4 + length;
      if (pending.length < end) return;
      try {
        const message = JSON.parse(
          pending.subarray(boundary + 4, end).toString(),
        ) as ServerMessage;
        if (message.type === "response" && message.request_seq) {
          const request = requests.get(message.request_seq);
          requests.delete(message.request_seq);
          if (message.success) request?.resolve(message);
          else
            request?.reject(
              new Error(message.message ?? "tsserver request failed"),
            );
        }
      } catch (error) {
        rejectAll(error instanceof Error ? error : new Error(String(error)));
      }
      pending = pending.subarray(end);
    }
  });
  const request = (
    command: "open" | "semanticDiagnosticsSync",
    args: { file: string; projectRootPath?: string },
  ) =>
    new Promise<ServerMessage>((resolve, reject) => {
      const seq = ++sequence;
      const timer = setTimeout(() => {
        requests.delete(seq);
        reject(new Error(`tsserver ${command} timed out`));
      }, 20000);
      requests.set(seq, {
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      server.stdin.write(
        JSON.stringify({ seq, type: "request", command, arguments: args }) +
          "\n",
      );
    });
  try {
    await request("open", { file: input, projectRootPath: fixture });
    const response = await request("semanticDiagnosticsSync", { file: input });
    expect(response.body, stderr).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringContaining("floatingEffect"),
        }),
      ]),
    );
  } finally {
    server.stdin.end();
    server.kill();
    await closed;
  }
}, 45000);
