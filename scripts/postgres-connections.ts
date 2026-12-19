import {
  readWorktreePostgres,
  ensureWorktreePostgres,
} from "./worktree/postgres";

export const postgresBindings = ["CONTROL_DB", "SHARD_0", "SHARD_1"] as const;
export type PostgresBinding = (typeof postgresBindings)[number];

export const connectionVariable = (binding: string) =>
  `POSTGRES_${binding}_URL`;

const CONNECTION_ALIASES: Readonly<Record<PostgresBinding, readonly [string, string]>> = {
  CONTROL_DB: ["POSTGRES_CONTROL_DB_URL", "CONTROL_DATABASE_URL"],
  SHARD_0: ["POSTGRES_SHARD_0_URL", "SHARD_0_DATABASE_URL"],
  SHARD_1: ["POSTGRES_SHARD_1_URL", "SHARD_1_DATABASE_URL"],
};

export function connectionVariables(binding: string): readonly string[] {
  if (binding === "CONTROL_DB" || binding === "SHARD_0" || binding === "SHARD_1") {
    return CONNECTION_ALIASES[binding];
  }
  return [connectionVariable(binding)];
}

function stripMatchingOuterQuotes(value: string): string {
  if (value.length < 2) return value;
  const quote = value[0];
  if ((quote !== '"' && quote !== "'") || value[value.length - 1] !== quote) {
    return value;
  }
  for (let i = 1; i < value.length - 1; i++) {
    if (value[i] === quote) {
      if (quote === '"' && value[i + 1] === '"') {
        i += 1;
        continue;
      }
      return value;
    }
  }
  return value.slice(1, -1);
}

function tokenizePostgresOptions(options: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < options.length; i++) {
    const ch = options[i]!;
    if (quote !== null) {
      current += ch;
      if (ch === quote) {
        if (quote === '"' && options[i + 1] === '"') {
          current += options[++i]!;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "\\" && i + 1 < options.length) {
      current += options[++i]!;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function splitCommaSeparatedSchemas(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quote !== null) {
      current += ch;
      if (ch === quote) {
        if (quote === '"' && value[i + 1] === '"') {
          current += value[++i]!;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function normalizeSchemaEntry(rawEntry: string): string {
  let entry = rawEntry.trim();
  while (entry.length >= 2 && entry.startsWith("'") && entry.endsWith("'")) {
    const unwrapped = stripMatchingOuterQuotes(entry);
    if (unwrapped === entry) break;
    entry = unwrapped.trim();
  }
  if (!entry) return "";
  if (entry.startsWith('"') && entry.endsWith('"')) {
    const unwrapped = stripMatchingOuterQuotes(entry);
    if (unwrapped !== entry) {
      return unwrapped.replace(/""/g, '"').trim();
    }
  }
  return entry.toLowerCase();
}

function extractEffectiveSearchPath(
  optionsRaw: string,
  username: string,
): string {
  if (!optionsRaw) return "public";
  const tokens = tokenizePostgresOptions(optionsRaw);
  let rawSearchPath: string | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const token = stripMatchingOuterQuotes(tokens[i]!).trim();
    let matchedValue: string | undefined;

    if (token === "-c" && i + 1 < tokens.length) {
      const next = stripMatchingOuterQuotes(tokens[++i]!).trim();
      const m = /^search_path\s*=\s*(.*)$/i.exec(next);
      if (m) {
        matchedValue = m[1] ?? "";
      }
    } else {
      const shortMatch = /^-c\s*search_path\s*=\s*(.*)$/i.exec(token);
      if (shortMatch) {
        matchedValue = shortMatch[1] ?? "";
      } else {
        const longMatch = /^--search_path\s*=\s*(.*)$/i.exec(token);
        if (longMatch) {
          matchedValue = longMatch[1] ?? "";
        }
      }
    }

    if (matchedValue !== undefined) {
      while (
        matchedValue.trimEnd().endsWith(",") &&
        i + 1 < tokens.length &&
        !tokens[i + 1]!.startsWith("-")
      ) {
        matchedValue += tokens[++i]!;
      }
      rawSearchPath = matchedValue;
    }
  }

  if (rawSearchPath === undefined) return "public";

  let cleaned = rawSearchPath.trim();
  while (cleaned.length >= 2 && cleaned.startsWith("'") && cleaned.endsWith("'")) {
    const unwrapped = stripMatchingOuterQuotes(cleaned);
    if (unwrapped === cleaned) break;
    cleaned = unwrapped.trim();
  }

  const schemas = splitCommaSeparatedSchemas(cleaned)
    .map(normalizeSchemaEntry)
    .filter((entry) => entry.length > 0);

  if (schemas.length === 0) return "public";

  const firstConcrete = schemas.find((entry) => entry !== "$user");
  if (firstConcrete) return firstConcrete;

  if (username) {
    try {
      const decodedUser = decodeURIComponent(username).trim().toLowerCase();
      if (decodedUser) return decodedUser;
    } catch {
      // Fall back to default public schema if username cannot be decoded.
    }
  }
  return "public";
}

function parsePostgresUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `${label} must be a valid Postgres connection URL (credentials redacted). See docs/DATABASE.md.`,
    );
  }
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    parsed.hostname.length === 0
  ) {
    throw new Error(
      `${label} must be a valid Postgres connection URL (postgres:// or postgresql://). See docs/DATABASE.md.`,
    );
  }
  for (const key of parsed.searchParams.keys()) {
    if (key.toLowerCase() === "schema") {
      throw new Error(
        `${label} uses unsupported "?schema=" query parameter. node-postgres (pg) ignores ?schema=; use options=-c search_path=<schema> or separate Postgres databases/roles instead. See docs/DATABASE.md.`,
      );
    }
  }
  return parsed;
}

export function postgresConnection(
  binding: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const variables = connectionVariables(binding);
  for (const variable of variables) {
    const candidate = env[variable]?.trim();
    if (candidate) {
      parsePostgresUrl(candidate, variable);
      return candidate;
    }
  }
  const label = variables.join(" (or ");
  const closed = variables.length > 1 ? `${label})` : label;
  throw new Error(
    `Set ${closed} to a Postgres connection URL. Control and tenant planes require separate Postgres URLs (single DATABASE_URL fallback is not supported). See docs/DATABASE.md.`,
  );
}

function normalizedPostgresTarget(rawUrl: string, label: string): string {
  const parsed = parsePostgresUrl(rawUrl, label);
  const rawHost = parsed.hostname.toLowerCase();
  const host =
    rawHost === "localhost" ||
    rawHost === "127.0.0.1" ||
    rawHost === "[::1]" ||
    rawHost === "::1"
      ? "127.0.0.1"
      : rawHost;
  const port = parsed.port || "5432";
  let database: string;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  } catch {
    throw new Error(
      `${label} contains an invalid percent-encoded database name (credentials redacted). See docs/DATABASE.md.`,
    );
  }
  const optionsCombined = parsed.searchParams.getAll("options").join(" ").trim();
  const effectiveSchema = extractEffectiveSearchPath(
    optionsCombined,
    parsed.username,
  );
  return `${host}:${port}/${database}:${effectiveSchema}`;
}

export function resolvePostgresConnections(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<PostgresBinding, string> {
  const resolved: Record<PostgresBinding, string> = {
    CONTROL_DB: postgresConnection("CONTROL_DB", env),
    SHARD_0: postgresConnection("SHARD_0", env),
    SHARD_1: postgresConnection("SHARD_1", env),
  };

  const controlNames = connectionVariables("CONTROL_DB").join(" / ");
  const controlTarget = normalizedPostgresTarget(
    resolved.CONTROL_DB,
    controlNames,
  );
  for (const shard of ["SHARD_0", "SHARD_1"] as const) {
    const shardNames = connectionVariables(shard).join(" / ");
    if (normalizedPostgresTarget(resolved[shard], shardNames) === controlTarget) {
      throw new Error(
        `Postgres plane collision: ${controlNames} resolves to the same database/schema as ${shardNames}. Control and tenant planes must use separate Postgres databases or schemas before running migrations.`,
      );
    }
  }

  return resolved;
}

export async function resolveLocalPostgres(root: string, provision = false) {
  const owned = provision
    ? await ensureWorktreePostgres(root)
    : await readWorktreePostgres(root);
  if (!owned) {
    throw new Error(
      "Run pnpm infra:ensure to create this worktree's local Postgres schemas",
    );
  }
  return owned.urls;
}

export async function configureLocalPostgres(root: string) {
  const urls = await resolveLocalPostgres(root, true);
  for (const binding of postgresBindings) {
    for (const variable of connectionVariables(binding)) {
      process.env[variable] = urls[binding];
    }
  }
  return urls;
}
