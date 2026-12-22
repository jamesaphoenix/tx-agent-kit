# CLI and worktree development

Run from the repository root or any workspace package directory. Every app/package has a `cli` forwarding script. The checkout root comes from Git, not the invocation's directory. The CLI is built with pure `effect/cli`, `@tx-agent-kit/local-runtime`, and `effect/http` (`HttpClient`).

## Local execution (direct Postgres, zero HTTP hop)

```sh
pnpm cli dev status --json
pnpm cli dev doctor
pnpm cli dev seed --all
pnpm cli org list
pnpm cli workspace create --name "Feature prototype"
pnpm cli members invite --email teammate@example.test --role member
pnpm cli credits balance
pnpm cli feedback create --title "Improve workspace switching" --description "Keep the selected workspace visible"
pnpm cli jobs list
pnpm cli jobs drain
pnpm cli email previews
```

Local is the default. There is no implicit staging or production target. When `pnpm dev` is not running, the CLI acquires the worktree `state` lock, calls `openNodeAppEnv` directly against this worktree's isolated Postgres schemas (`control_db`, `shard_0`, `shard_1`), runs `createApplication(env)`, and executes operations directly with real Better Auth sessions and zero HTTP hop. Normal completion and `SIGINT`/`SIGTERM` dispose the runtime bounded by `TX_CLI_SHUTDOWN_TIMEOUT_MS` and release the lock.

`jobs drain` processes pending Postgres `domain_events` directly via `@tx-agent-kit/application` (`loadDomainEvent`, `eventRecipients`, `notifyEventRecipient`, `enrollEventCampaigns`, `publishDomainEvent`), sweeps campaigns/automations when enabled, and drains pending emails without requiring a running background server.

`pnpm cli dev status [--json|--human]` and `pnpm cli dev doctor` are strictly read-only: they never seed, mutate Postgres, or create `state/` files.

Seeding is explicit via `pnpm cli dev seed [--all]`. `--persona owner|admin|member` creates distinct authenticated accounts and membership assignments with real role and workspace permission checks. The 1,000-credit local fixture grant is local-only and has no HTTP endpoint.

Override active context with `--org ID` / `--workspace ID`, or save a verified choice:

```sh
pnpm cli context set --org ID --workspace ID
pnpm cli context show
pnpm cli credits balance --persona member
pnpm cli dev reset --yes
```

`dev reset --yes` refuses to run while `pnpm dev` is active. When stopped, it drops and recreates this worktree's isolated Postgres schemas (`wt_<id>`) and deletes persona context files while keeping source, configuration, and remote profiles intact.

Pending emails are locally previewed. Auth reset/invitation links appear in CLI stderr or dev logs; `email previews` lists stored organization outbox emails. Server-side local external effects require explicit `LOCAL_EXTERNAL_EFFECTS=true` plus provider credentials.

## Worktrees and the web app

```sh
pnpm worktree:create feature/my-feature
# Optional base ref or skip install/fixture setup:
pnpm worktree:create feature/another HEAD --no-setup
```

The helper creates a checkout inside `<repository>/.worktrees/<branch>`, installs dependencies, provisions isolated Postgres schemas, and seeds local personas. Each worktree has its own ignored `state/`, Postgres schema/role, random local `AUTH_SECRET` (`state/postgres/dev.env`), ports, and selected context.

`pnpm dev` (powered by `DevRuntime` in `@tx-agent-kit/local-runtime`) acquires the `state/dev` lock, seeds local personas, allocates distinct ports (API default 4000+, Web default 3310+, Effect UI DevTools MCP default 4774+), supervises Node `apps/api`, optional `apps/worker`, and Vite `apps/web`, and writes `state/runtime.json` (`apiUrl`, `webUrl`, `devtoolsMcpUrl`, `devtoolsMcpPort`, `postgresUrls`, `worktreeId`, `dbSchema`) after `/api/health` matches this worktree's `x-tx-worktree` header.

While `pnpm dev` is active, CLI commands automatically attach over loopback HTTP via `effect/http` (`HttpClient`) after verifying the `x-tx-worktree` header. On `SIGINT`/`SIGTERM`, `DevRuntime` tears down all supervised child process groups cleanly and removes `state/runtime.json`.

## Discoverable, machine-readable commands

```sh
pnpm --silent cli --help
pnpm --silent cli ops list
pnpm --silent cli ops list --static --json
pnpm --silent cli ops schema createWorkspace
pnpm --silent cli ops call createWorkspace --input '{"name":"Prototype"}'
pnpm --silent cli workspace create --input @request.json
cat request.json | pnpm --silent cli workspace create --input -
pnpm --silent cli workspace create --name Prototype --dry-run
```

Success is a JSON envelope (`{ ok: true, data, meta }`) on stdout. Failures are JSON on stderr with a nonzero exit code. `pnpm --silent` removes pnpm's own banners. `--human` renders human-readable output. A list prints one page: pass its `nextCursor` as `--cursor` to get the next one, which `--human` reminds you of below the page. Named options convert hyphenated names to contract fields, while `--input` supports inline JSON, `@file`, or `-` for stdin. An operation that cannot be undone requires `--yes`. On a remote profile, so does one that spends money or credits, or opens a payment page. The CLI reads both from the operation's declared `effects`.

The application operation catalog and `EdgeApi` drive HTTP, typed `makeEdgeClient`, CLI discovery/execution, and MCP surfaces. A newly scaffolded domain (`pnpm scaffold:domain`) immediately gains CLI discovery and CRUD commands.

## Explicit remote profiles

```sh
pnpm cli auth login --profile staging --url https://staging.your-product.example
pnpm cli credits balance --profile staging --org ID
pnpm cli auth logout --profile staging
```

Device login prints a browser authorization URL/code and polls for a real session. HTTPS is required except on loopback. Named profiles live under `~/.config/<project slug>/` with mode 600. Remote calls use `effect/http` (`HttpClient`) and require explicit organization/workspace flags; local context is never copied to a remote profile.

For automation, read a scoped organization key from an environment variable without placing it in command arguments:

```sh
pnpm cli auth login --profile staging --url https://staging.your-product.example --token-env PRODUCT_API_KEY
```

## Compact check output

```sh
pnpm --silent check --label unit -- pnpm test
pnpm --silent check --json --label types -- pnpm type-check
pnpm --silent check --json --timeout-ms 60000 --label policy -- pnpm test policy.test.ts
```

Successful commands print one summary; failures also print the full retained log on stderr. JSON mode produces one stdout object with status, exact exit code, duration, log and summary artifact paths. Artifacts live in mode-600 files under `state/commands`. Arguments are passed directly without a shell and are not copied into summaries. Missing executables return 127, timeouts 124, and interruptions retain signal-derived status. Signals target the owned child process group so interrupted checks do not leave background runners behind. Do not run commands that intentionally print credentials through a diagnostic logger.

## Inspect the running web app

`pnpm dev` starts an Effect UI DevTools MCP server beside the web app. Get its address from `devtoolsMcpUrl` in `pnpm --silent cli dev status --json` (default `http://127.0.0.1:4774/mcp`, port set by `EFFECT_UI_DEVTOOLS_PORT`). Browsers with WebMCP reach the same tools through `navigator.modelContext`.

An agent can read the message log, component state, commands and subscriptions, and dispatch messages into running components. The tools are left out of production builds.

A terminal UI built with `@effect/ui-opentui` can report to the same inspector: provide `terminalDevToolsLayer()` from `@tx-agent-kit/local-runtime/devtools`. When Vite is not running, start the inspector with `pnpm exec effect-ui-devtools`.

See [operation policy](OPERATION-POLICY.md) for live discovery, [worktrees](WORKTREES.md) for their lifecycle, and [http-vcr](../packages/tooling/http-vcr/README.md) for recorded provider calls.
