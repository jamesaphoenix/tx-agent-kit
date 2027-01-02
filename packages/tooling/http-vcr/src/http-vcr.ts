import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { Schema } from "effect";
import { canonicalJson, type JsonValue } from "@tx-agent-kit/runtime";

const secretKey =
  /authorization|cookie|secret|password|credential|signature|\bsig\b|\bcode\b|api[_-]?key|(?:access|refresh|id|auth|api|session|bearer|csrf|xsrf)[_-]?token|\btoken\b|code_verifier/i;
const redacted = "[REDACTED]";
const DEFAULT_MAX_BODY_BYTES = 1048576;
const DEFAULT_MATCH_HEADERS = [
  "accept",
  "content-type",
  "idempotency-key",
  "openai-organization",
  "openai-project",
  "anthropic-version",
] as const;
const RECORDED_RESPONSE_HEADERS = new Set([
  "content-type",
  "retry-after",
  "x-request-id",
]);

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

interface SecretScrubber {
  readonly sensitive: (key: string) => boolean;
  readonly text: (value: string) => string;
  readonly scrub: (value: JsonValue) => JsonValue;
  readonly addSecret: (value: string) => void;
}

function createSecretScrubber(
  initialSecrets: readonly string[] | undefined,
  extraSensitiveKeys: readonly string[] | undefined,
): SecretScrubber {
  const secrets = new Set((initialSecrets ?? []).filter(Boolean));
  const sensitive = (key: string) =>
    secretKey.test(key) || (extraSensitiveKeys ?? []).includes(key);
  const text = (value: string) =>
    [...secrets]
      .sort((a, b) => b.length - a.length)
      .reduce((result, secret) => result.replaceAll(secret, redacted), value);
  const remember = (value: JsonValue): void => {
    if (typeof value === "string" && value) secrets.add(value);
    else if (Array.isArray(value)) value.forEach(remember);
    else if (value && typeof value === "object") {
      Object.values(value).forEach(remember);
    }
  };
  const scrub = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        if (sensitive(key)) remember(entry);
      }
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          sensitive(key) ? redacted : scrub(entry),
        ]),
      );
    }
    return typeof value === "string" ? text(value) : value;
  };
  return {
    sensitive,
    text,
    scrub,
    addSecret: (value: string) => {
      if (value) secrets.add(value);
    },
  };
}

async function readStreamWithLimit(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBodyBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) {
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
  return bytes;
}

async function readSerializedBody(
  message: Pick<Response, "headers" | "body">,
  maxBodyBytes: number,
  scrubber: SecretScrubber,
): Promise<string | null> {
  const reader = message.body?.getReader();
  if (!reader) return null;
  const bytes = await readStreamWithLimit(reader, maxBodyBytes);
  if (!bytes.byteLength) return null;
  const type = message.headers.get("content-type") ?? "";
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (type.includes("json")) return canonicalJson(scrubber.scrub(decodeJson(raw)));
  if (type.includes("application/x-www-form-urlencoded")) {
    return canonicalJson(scrubber.scrub(Object.fromEntries(new URLSearchParams(raw))));
  }
  if (type.startsWith("text/")) return scrubber.text(raw);
  throw new Error("HTTP VCR records JSON, form and text contracts only");
}

function recordSensitiveHeaderSecrets(
  headers: Headers,
  scrubber: SecretScrubber,
): void {
  for (const [key, value] of headers) {
    if (!scrubber.sensitive(key)) continue;
    scrubber.addSecret(value);
    if (/^(Bearer|Basic) /i.test(value)) {
      scrubber.addSecret(value.slice(value.indexOf(" ") + 1));
    }
    if (key.toLowerCase() !== "cookie") continue;
    for (const cookie of value.split(";")) {
      const at = cookie.indexOf("=");
      if (at >= 0) scrubber.addSecret(cookie.slice(at + 1).trim());
    }
  }
}

function sanitizeRequestUrl(rawUrl: string, scrubber: SecretScrubber): URL {
  const url = new URL(rawUrl);
  if (url.username) scrubber.addSecret(url.username);
  if (url.password) scrubber.addSecret(url.password);
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const [key, value] of url.searchParams) {
    if (!scrubber.sensitive(key)) continue;
    scrubber.addSecret(value);
    url.searchParams.set(key, redacted);
  }
  url.searchParams.sort();
  return url;
}

function buildRequestSignature(
  request: Request,
  url: URL,
  requestBody: string | null,
  options: {
    readonly matchHeaders: readonly string[];
    readonly scrubber: SecretScrubber;
  },
): string {
  const { matchHeaders, scrubber } = options;
  return canonicalJson({
    method: request.method,
    url: scrubber.text(url.toString()),
    body: requestBody,
    headers: Object.fromEntries(
      matchHeaders
        .map((key) => key.toLowerCase())
        .filter((key) => !scrubber.sensitive(key))
        .sort()
        .flatMap((key) => {
          const value = request.headers.get(key);
          return value === null ? [] : [[key, scrubber.text(value)]];
        }),
    ),
  });
}

async function readClonedBodyOrCancel(
  message: Request | Response,
  maxBodyBytes: number,
  scrubber: SecretScrubber,
): Promise<string | null> {
  try {
    return await readSerializedBody(message.clone(), maxBodyBytes, scrubber);
  } catch (error) {
    await message.body?.cancel();
    throw error;
  }
}

async function writeCassetteAtomically(
  path: string,
  interactions: readonly Interaction[],
): Promise<void> {
  const directory = dirname(path);
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await mkdir(directory, { recursive: true });
  await writeFile(
    temporary,
    JSON.stringify({ version: 1, interactions }, null, 2) + "\n",
    { mode: 0o600 },
  );
  await rename(temporary, path);
}

async function loadInitialInteractions(
  options: HttpVcrOptions,
): Promise<Interaction[]> {
  if (options.mode !== "replay") return [];
  const raw = await readFile(options.path, "utf8");
  return [...Schema.decodeSync(Schema.fromJsonString(Cassette))(raw).interactions];
}

export async function createHttpVcr(options: HttpVcrOptions) {
  const scrubber = createSecretScrubber(options.secrets, options.sensitiveKeys);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const matchHeaders = options.matchHeaders ?? DEFAULT_MATCH_HEADERS;
  const state = {
    interactions: await loadInitialInteractions(options),
    cursor: 0,
    inFlight: 0,
  };

  const replayInteraction = (signature: string): Response => {
    const interaction = state.interactions[state.cursor];
    if (!interaction || interaction.request !== signature) {
      throw new Error(
        `Unmatched HTTP VCR request at interaction ${state.cursor + 1}`,
      );
    }
    state.cursor++;
    return new Response(interaction.response.body, {
      status: interaction.response.status,
      statusText: interaction.response.statusText,
      headers: interaction.response.headers,
    });
  };

  const recordInteraction = async (
    request: Request,
    signature: string,
  ): Promise<Response> => {
    const index = state.cursor++;
    state.inFlight++;
    try {
      const response = await (options.fetch ?? globalThis.fetch)(request);
      const responseBody = await readClonedBodyOrCancel(
        response,
        maxBodyBytes,
        scrubber,
      );
      const headers = Object.fromEntries(
        [...response.headers]
          .filter(([key]) => RECORDED_RESPONSE_HEADERS.has(key))
          .map(([key, value]) => [key, scrubber.text(value)]),
      );
      state.interactions[index] = {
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
      state.inFlight--;
    }
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const parsedUrl = new URL(request.url);
    if (!options.origins.includes(parsedUrl.origin)) {
      throw new Error("HTTP VCR origin is not allowlisted");
    }
    recordSensitiveHeaderSecrets(request.headers, scrubber);
    const url = sanitizeRequestUrl(request.url, scrubber);
    const requestBody = await readClonedBodyOrCancel(
      request,
      maxBodyBytes,
      scrubber,
    );
    const signature = buildRequestSignature(request, url, requestBody, {
      matchHeaders,
      scrubber,
    });
    return options.mode === "replay"
      ? replayInteraction(signature)
      : recordInteraction(request, signature);
  };

  return {
    fetch,
    assertComplete: () => {
      if (
        options.mode === "replay" &&
        state.cursor !== state.interactions.length
      ) {
        throw new Error(
          `Unconsumed HTTP VCR interactions: ${state.interactions.length - state.cursor}`,
        );
      }
    },
    save: async () => {
      if (options.mode !== "record") {
        throw new Error("Replay cassettes are read-only");
      }
      if (
        state.inFlight ||
        state.interactions.length !== state.cursor ||
        state.interactions.filter(Boolean).length !== state.cursor
      ) {
        throw new Error("Cannot save incomplete HTTP interactions");
      }
      // Scrub again so secrets discovered in later responses cannot survive in earlier snapshots.
      state.interactions = state.interactions.map((item) => ({
        ...item,
        request: canonicalJson(scrubber.scrub(decodeJson(item.request))),
        response: {
          ...item.response,
          body:
            item.response.body === null
              ? null
              : scrubber.text(item.response.body),
        },
      }));
      await writeCassetteAtomically(options.path, state.interactions);
    },
  };
}
