export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Stable JSON encoding for comparison and idempotency keys. */
export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/** Strip JSONC comments (`//` and block comments) and trailing commas outside string literals. */
export function stripJsonc(input: string): string {
  let withoutComments = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inString) {
      withoutComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      withoutComments += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n" && input[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i < input.length &&
        !(input[i] === "*" && input[i + 1] === "/")
      ) {
        if (input[i] === "\n" || input[i] === "\r") {
          withoutComments += input[i]!;
        }
        i += 1;
      }
      if (i < input.length) i += 2;
      continue;
    }

    withoutComments += ch;
    i += 1;
  }

  let out = "";
  inString = false;
  escaped = false;
  for (let j = 0; j < withoutComments.length; j += 1) {
    const ch = withoutComments[j]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (
        k < withoutComments.length &&
        (withoutComments[k] === " " ||
          withoutComments[k] === "\t" ||
          withoutComments[k] === "\r" ||
          withoutComments[k] === "\n")
      ) {
        k += 1;
      }
      const lookahead = withoutComments[k];
      if (lookahead === "}" || lookahead === "]") {
        continue;
      }
    }
    out += ch;
  }

  return out;
}
