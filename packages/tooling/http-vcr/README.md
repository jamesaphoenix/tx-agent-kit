# HTTP recording and replay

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
