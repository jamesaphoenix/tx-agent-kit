import {
  openDatabaseBindings,
  type DatabaseEnv,
  type DatabaseUrls,
} from "./providers/postgres/driver";
import { localSettings, type Settings } from "./settings";
import { writeLog } from "./telemetry";

export interface KeyValueStore {
  readonly get: (key: string) => Promise<string | null>;
  readonly put: (
    key: string,
    value: string,
    opts?: { expirationTtl?: number },
  ) => Promise<void>;
  readonly delete: (key: string) => Promise<void>;
  readonly list?: (opts?: {
    prefix?: string;
  }) => Promise<{ keys: { name: string }[] }>;
}

export interface ObjectStoreItem {
  readonly body: ReadableStream<Uint8Array> | null;
  arrayBuffer: () => Promise<ArrayBuffer>;
  text: () => Promise<string>;
  readonly customMetadata?: Record<string, string>;
}

export interface ObjectStore {
  readonly get: (key: string) => Promise<ObjectStoreItem | null>;
  readonly put: (
    key: string,
    value: string | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
    opts?: { customMetadata?: Record<string, string> },
  ) => Promise<void>;
  readonly delete: (key: string) => Promise<void>;
}

export interface RateLimiter {
  readonly limit: (opts: { key: string }) => Promise<{ success: boolean }>;
}

/** What every request and background job works with: its databases, stores and settings. */
export interface AppEnv extends DatabaseEnv, Settings {
  readonly BUCKET: ObjectStore;
  readonly KV: KeyValueStore;
  readonly RATE_LIMITER?: RateLimiter;
  readonly API_KEY_RATE_LIMITER?: RateLimiter;
}

export const createMemoryKv = (): KeyValueStore => {
  const entries = new Map<string, { value: string; expiresAt?: number }>();
  const isExpired = (entry: { expiresAt?: number }, now: number) =>
    entry.expiresAt !== undefined && now >= entry.expiresAt;

  return {
    get: async (key) => {
      const entry = entries.get(key);
      if (!entry) return null;
      if (isExpired(entry, Date.now())) {
        entries.delete(key);
        return null;
      }
      return entry.value;
    },
    put: async (key, value, opts) => {
      entries.set(key, {
        value,
        ...(opts?.expirationTtl !== undefined
          ? { expiresAt: Date.now() + opts.expirationTtl * 1000 }
          : {}),
      });
    },
    delete: async (key) => {
      entries.delete(key);
    },
    list: async (opts) => {
      const now = Date.now();
      const prefix = opts?.prefix ?? "";
      const keys: { name: string }[] = [];
      for (const [key, entry] of entries) {
        if (isExpired(entry, now)) {
          entries.delete(key);
          continue;
        }
        if (prefix.length === 0 || key.startsWith(prefix)) {
          keys.push({ name: key });
        }
      }
      return { keys };
    },
  };
};

async function toBytes(
  value: string | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  const reader = value.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if (chunk) {
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export const createMemoryObjectStore = (): ObjectStore => {
  const objects = new Map<
    string,
    { bytes: Uint8Array; customMetadata?: Record<string, string> }
  >();

  return {
    get: async (key) => {
      const stored = objects.get(key);
      if (!stored) return null;
      const snapshot = new Uint8Array(stored.bytes);
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(snapshot));
            controller.close();
          },
        }),
        arrayBuffer: async () =>
          snapshot.buffer.slice(
            snapshot.byteOffset,
            snapshot.byteOffset + snapshot.byteLength,
          ),
        text: async () => new TextDecoder().decode(snapshot),
        ...(stored.customMetadata
          ? { customMetadata: { ...stored.customMetadata } }
          : {}),
      };
    },
    put: async (key, value, opts) => {
      const bytes = await toBytes(value);
      objects.set(key, {
        bytes,
        ...(opts?.customMetadata
          ? { customMetadata: { ...opts.customMetadata } }
          : {}),
      });
    },
    delete: async (key) => {
      objects.delete(key);
    },
  };
};

const MAX_RATE_LIMIT_KEY_LENGTH = 128;
const DEFAULT_RATE_LIMIT_MAX_KEYS = 10_000;

export const createInMemoryRateLimiter = (options?: {
  readonly limit?: number;
  readonly windowMs?: number;
  readonly maxKeys?: number;
}): RateLimiter => {
  const maxRequests = options?.limit ?? 1000;
  const windowMs = options?.windowMs ?? 60_000;
  const maxKeys = Math.max(
    1,
    Math.floor(options?.maxKeys ?? DEFAULT_RATE_LIMIT_MAX_KEYS),
  );
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let nextPruneAt = Date.now() + windowMs;

  // Because windowMs is fixed and expired entries are deleted before re-insertion,
  // Map insertion order is sorted by ascending resetAt; head-pruning exits in O(1) on the first live entry.
  const pruneExpired = (now: number) => {
    for (const [entryKey, entry] of buckets) {
      if (now < entry.resetAt) {
        break;
      }
      buckets.delete(entryKey);
    }
    nextPruneAt = now + windowMs;
  };

  return {
    limit: async ({ key }) => {
      const normalizedKey = key.trim().slice(0, MAX_RATE_LIMIT_KEY_LENGTH);
      const now = Date.now();
      if (now >= nextPruneAt) {
        pruneExpired(now);
      }
      const current = buckets.get(normalizedKey);
      if (current && now < current.resetAt) {
        if (current.count >= maxRequests) {
          return { success: false };
        }
        current.count += 1;
        return { success: true };
      }
      if (current) {
        buckets.delete(normalizedKey);
      }
      if (buckets.size >= maxKeys) {
        pruneExpired(now);
      }
      while (buckets.size >= maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
      buckets.set(normalizedKey, { count: 1, resetAt: now + windowMs });
      return { success: maxRequests > 0 };
    },
  };
};

export interface OpenNodeAppEnvOptions {
  readonly urls: DatabaseUrls;
  /** What differs from a local process with nothing set. */
  readonly overrides?: Partial<AppEnv>;
}

export interface OpenedNodeAppEnv {
  readonly env: AppEnv;
  /** Closes the databases. */
  readonly dispose: () => Promise<void>;
}

export function openNodeAppEnv({
  urls,
  overrides,
}: OpenNodeAppEnvOptions): OpenedNodeAppEnv {
  const settings = { ...localSettings, ...overrides };
  const database = openDatabaseBindings(urls, (entry) => void writeLog(settings, entry));
  return {
    env: {
      ...database.env,
      BUCKET: createMemoryObjectStore(),
      KV: createMemoryKv(),
      RATE_LIMITER: createInMemoryRateLimiter(),
      API_KEY_RATE_LIMITER: createInMemoryRateLimiter(),
      ...settings,
    },
    dispose: database.dispose,
  };
}
