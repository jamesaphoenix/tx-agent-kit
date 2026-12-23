import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { Schema } from "effect";
import { canonicalJson, type JsonValue } from "@tx-agent-kit/runtime";
const secretKey =
  /authorization|cookie|secret|password|credential|signature|\bsig\b|\bcode\b|api[_-]?key|(?:access|refresh|id|auth|api|session|bearer|csrf|xsrf)[_-]?token|\btoken\b|code_verifier/i;
const redacted = "[REDACTED]";
const Interaction = Schema.Struct({
  request: Schema.String,
  response: Schema.Struct({
    status: Schema.Int,
    statusText: Schema.String,
    headers: Schema.Record(Schema.String, Schema.String),
    body: Schema.NullOr(Schema.String),
  }),
});
const Cassette = Schema.Struct({
  version: Schema.Literal(1),
  interactions: Schema.Array(Interaction),
});
type Interaction = typeof Interaction.Type;
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));
export interface HttpVcrOptions {
  readonly path: string;
  readonly mode: "record" | "replay";
  /** Explicit provider allowlist, including in record mode. No automatic network fallback. */
  readonly origins: readonly string[];
  readonly fetch?: typeof globalThis.fetch;
  readonly secrets?: readonly string[];
  readonly matchHeaders?: readonly string[];
  readonly sensitiveKeys?: readonly string[];
  readonly maxBodyBytes?: number;
}
export async function createHttpVcr(options: HttpVcrOptions) {
  const secrets = new Set((options.secrets ?? []).filter(Boolean));
  const sensitive = (key: string) =>
    secretKey.test(key) || (options.sensitiveKeys ?? []).includes(key);
  const text = (value: string) =>
    [...secrets]
      .sort((a, b) => b.length - a.length)
      .reduce((result, secret) => result.replaceAll(secret, redacted), value);
  const remember = (value: JsonValue): void => {
    if (typeof value === "string" && value) secrets.add(value);
    else if (Array.isArray(value)) value.forEach(remember);
    else if (value && typeof value === "object")
      Object.values(value).forEach(remember);
  };
  const scrub = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value))
        if (sensitive(key)) remember(entry);
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          sensitive(key) ? redacted : scrub(entry),
        ]),
      );
    }
    return typeof value === "string" ? text(value) : value;
  };
  const body = async (
    message: Pick<Response, "headers" | "body">,
  ): Promise<string | null> => {
    const chunks: Uint8Array[] = [],
      reader = message.body?.getReader();
    let size = 0;
    if (reader)
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > (options.maxBodyBytes ?? 1048576)) {
            // This ends when the caller cancels its copy of the body too.
            void reader.cancel();
            throw new Error("HTTP VCR body exceeds cassette limit");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (!bytes.byteLength) return null;
    const type = message.headers.get("content-type") ?? "";
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (type.includes("json"))
      return canonicalJson(
        scrub(decodeJson(raw)),
      );
    if (type.includes("application/x-www-form-urlencoded"))
      return canonicalJson(scrub(Object.fromEntries(new URLSearchParams(raw))));
    if (type.startsWith("text/")) return text(raw);
    throw new Error("HTTP VCR records JSON, form and text contracts only");
  };
  let interactions: Interaction[] =
    options.mode === "replay"
      ? [
          ...Schema.decodeSync(Schema.fromJsonString(Cassette))(
            await readFile(options.path, "utf8"),
          ).interactions,
        ]
      : [];
  let cursor = 0,
    inFlight = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init),
      url = new URL(request.url);
    if (!options.origins.includes(url.origin))
      throw new Error("HTTP VCR origin is not allowlisted");
    for (const [key, value] of request.headers)
      if (sensitive(key)) {
        secrets.add(value);
        if (/^(Bearer|Basic) /i.test(value))
          secrets.add(value.slice(value.indexOf(" ") + 1));
        if (key.toLowerCase() === "cookie")
          for (const cookie of value.split(";")) {
            const at = cookie.indexOf("=");
            if (at >= 0) secrets.add(cookie.slice(at + 1).trim());
          }
      }
    if (url.username) secrets.add(url.username);
    if (url.password) secrets.add(url.password);
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const [key, value] of url.searchParams)
      if (sensitive(key)) {
        secrets.add(value);
        url.searchParams.set(key, redacted);
      }
    url.searchParams.sort();
    let requestBody: string | null;
    try {
      requestBody = await body(request.clone());
    } catch (error) {
      await request.body?.cancel();
      throw error;
    }
    const signature = canonicalJson({
      method: request.method,
      url: text(url.toString()),
      body: requestBody,
      headers: Object.fromEntries(
        (
          options.matchHeaders ?? [
            "accept",
            "content-type",
            "idempotency-key",
            "openai-organization",
            "openai-project",
            "anthropic-version",
          ]
        )
          .map((key) => key.toLowerCase())
          .filter((key) => !sensitive(key))
          .sort()
          .flatMap((key) => {
            const value = request.headers.get(key);
            return value === null ? [] : [[key, text(value)]];
          }),
      ),
    });
    if (options.mode === "replay") {
      const interaction = interactions[cursor];
      if (!interaction || interaction.request !== signature)
        throw new Error(
          `Unmatched HTTP VCR request at interaction ${cursor + 1}`,
        );
      cursor++;
      return new Response(interaction.response.body, {
        status: interaction.response.status,
        statusText: interaction.response.statusText,
        headers: interaction.response.headers,
      });
    }
    const index = cursor++;
    inFlight++;
    try {
      const response = await (options.fetch ?? globalThis.fetch)(request);
      let responseBody: string | null;
      try {
        responseBody = await body(response.clone());
      } catch (error) {
        await response.body?.cancel();
        throw error;
      }
      const headers = Object.fromEntries(
        [...response.headers]
          .filter(([key]) =>
            ["content-type", "retry-after", "x-request-id"].includes(key),
          )
          .map(([key, value]) => [key, text(value)]),
      );
      interactions[index] = {
        request: signature,
        response: {
          status: response.status,
          statusText: response.statusText,
          headers,
          body: responseBody,
        },
      };
      return response;
    } finally {
      inFlight--;
    }
  };
  return {
    fetch,
    assertComplete: () => {
      if (options.mode === "replay" && cursor !== interactions.length)
        throw new Error(
          `Unconsumed HTTP VCR interactions: ${interactions.length - cursor}`,
        );
    },
    save: async () => {
      if (options.mode !== "record")
        throw new Error("Replay cassettes are read-only");
      if (
        inFlight ||
        interactions.length !== cursor ||
        interactions.filter(Boolean).length !== cursor
      )
        throw new Error("Cannot save incomplete HTTP interactions");
      // Scrub again so secrets discovered in later responses cannot survive in earlier snapshots.
      interactions = interactions.map((item) => ({
        ...item,
        request: canonicalJson(
          scrub(
            decodeJson(item.request),
          ),
        ),
        response: {
          ...item.response,
          body: item.response.body === null ? null : text(item.response.body),
        },
      }));
      const directory = dirname(options.path),
        temporary = `${options.path}.${crypto.randomUUID()}.tmp`;
      await mkdir(directory, { recursive: true });
      await writeFile(
        temporary,
        JSON.stringify({ version: 1, interactions }, null, 2) + "\n",
        { mode: 0o600 },
      );
      await rename(temporary, options.path);
    },
  };
}
