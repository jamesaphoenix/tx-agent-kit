import { spawn } from "node:child_process";
export const command = (
  program: string,
  args: string[],
  cwd = process.cwd(),
  stderr = false,
) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      stdio: stderr ? ["inherit", 2, 2] : "inherit",
      shell: false,
      env: {
        ...process.env,
        ...(program === "pnpm" && process.env.npm_config_loglevel === "silent"
          ? { npm_config_loglevel: "info", npm_config_reporter: "append-only" }
          : {}),
      },
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${program} exited ${code}`)),
    );
  });
