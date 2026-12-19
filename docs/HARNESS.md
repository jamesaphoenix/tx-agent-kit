# Developer and agent harness

## Worktree lifecycle

All managed checkouts live inside the primary repository's `.worktrees/`. Commands accept the actual Git branch name.

```sh
pnpm worktree:create feature/example
pnpm worktree list
pnpm worktree verify feature/example
pnpm worktree setup feature/example
pnpm worktree stop feature/example
pnpm worktree remove feature/example                 # preview
pnpm worktree remove feature/example --yes          # after merge into main
```

Creation installs dependencies and seeds real local fixtures. `--no-setup` creates only the checkout. Failed setup retains the checkout and prints the resume command. Postgres uses restricted worktree schemas on the shared repository-owned server. Local credentials stay in ignored mode-600 state. CLI, API, and worker processes share the same resolved resources.

`pnpm dev` owns runtime ports and locks. Stop verifies process command and cwd ownership before signalling worktree processes; it leaves shared infrastructure running. Removal refuses dirty/unmerged checkouts and active runtime/setup locks, archives diagnostic artifacts, cleans only owned Temporal executions and Postgres schemas, then removes the checkout and merged branch. It never drops external databases or deletes remote branches.

See [WORKTREES.md](WORKTREES.md) for setup, explicit shared-infrastructure shutdown, legacy local data, and worktree isolation verification.

## Compact output

```sh
pnpm --silent check --label unit -- pnpm test
pnpm --silent check --json --label types -- pnpm type-check
pnpm --silent check --json --timeout-ms 60000 --label policy -- pnpm test policy.test.ts
```

Successful commands print one summary; failures also print the full retained log on stderr. JSON mode produces one stdout object with status, exact exit code, duration, log and summary artifact paths. Artifacts live in mode-600 files under `state/commands`. Arguments are passed directly without a shell and are not copied into summaries. Missing executables return 127, timeouts 124, and interruptions retain signal-derived status. Signals target the owned child process group so interrupted checks do not leave background runners behind. Do not run commands that intentionally print credentials through a diagnostic logger.

## HTTP recording and replay

Use the Node-only `@tx-agent-kit/http-vcr` package as an injected fetch transport in provider contract tests. Normal tests use replay without credentials or network. Record mode is explicit and only calls allowlisted origins. Record only against a controlled fixture/provider canary with its normal cost authorisation.

```ts
const cassette = await createHttpVcr({
  path: "state/http-vcr/provider.json",
  mode: "replay",
  origins: ["https://provider.example"],
});
// Supply cassette.fetch to the real provider adapter.
// Execute the scenario, then prove every interaction was consumed:
cassette.assertComplete();
```

For recording set `mode: "record"`, optionally supply a controlled `fetch`, execute the scenario and `await cassette.save()`. Writes are atomic. Failed or in-flight recordings cannot be saved. No mode silently falls back to live HTTP. Replay matches the next method, URL, content and relevant headers, including idempotency keys; unmatched, extra and unconsumed interactions fail. Use `matchHeaders` for additional provider contract headers.

Credentials in request headers, query strings and JSON/form fields are redacted. Known credential values are also scrubbed from bodies; `secrets` and `sensitiveKeys` extend this for provider-specific fields. Response cookies are omitted. Usage counts such as `prompt_tokens` and `completion_tokens` stay numeric. JSON, form and text bodies are supported, with a 1 MiB default body limit. Binary and streaming transport behaviour needs dedicated contract tests. Review redacted fixtures before committing them, especially personal data and provider-specific secrets. Synthetic email adapter tests exercise serialization and rejection replay; they do not claim a live provider recording.

Shared local infrastructure, resource isolation and lifecycle guarantees are described in [WORKTREES.md](WORKTREES.md). Verify changes with `pnpm test:hermetic`.
