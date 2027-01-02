import { isReadonlyArray, toQueryFields } from "@tx-agent-kit/query";
import { Result, Schema } from "effect";

export class RequestTargetError extends Schema.TaggedError<RequestTargetError>()(
  "RequestTargetError",
  { message: Schema.String },
) {}

/** Fields by name; an absent field may be left undefined. */
export type RequestFields = Readonly<Record<string, Schema.Json | undefined>>;

interface RequestTarget {
  readonly url: URL;
  /** The input without the fields used in the path. */
  readonly rest: RequestFields;
}

// A path is written `:id` in a contract and `{id}` in the OpenAPI document.
const PATH_PARAMETER = /:([a-zA-Z]+)|\{([^}]+)\}/g;

// `..` or an encoded slash would turn one endpoint's URL into another's.
const isSafeSegment = (value: string): boolean =>
  value !== "" &&
  value !== "." &&
  value !== ".." &&
  !/[/\\%]|\p{Cc}|\p{Cs}/u.test(value);

const appendQueryParameters = (url: URL, rest: RequestFields): void => {
  for (const [name, value] of Object.entries(toQueryFields(rest))) {
    // A list of values is sent as the same parameter several times.
    for (const item of isReadonlyArray(value) ? value : [value]) {
      if (item === undefined || item === null) continue;
      url.searchParams.append(
        name,
        typeof item === "object" ? JSON.stringify(item) : String(item),
      );
    }
  }
};

/** Where to send an operation: path parameters filled in and, for a read, the rest as a query. */
export const requestTarget = (
  origin: string,
  operation: { readonly method: string; readonly path: string },
  input: RequestFields,
): Result.Result<RequestTarget, RequestTargetError> => {
  const problems: string[] = [];
  const rest: Record<string, Schema.Json | undefined> = { ...input };
  const path = operation.path.replace(
    PATH_PARAMETER,
    (_match, colon: string | undefined, braced: string | undefined) => {
      const name = colon ?? braced ?? "";
      const value = input[name];
      delete rest[name];
      if (typeof value !== "string") {
        problems.push(`Missing path parameter ${name}`);
        return "";
      }
      if (!isSafeSegment(value)) {
        problems.push(`Invalid path parameter ${name}`);
        return "";
      }
      return encodeURIComponent(value);
    },
  );
  if (problems.length > 0) {
    return Result.fail(new RequestTargetError({ message: problems.join(", ") }));
  }
  const url = new URL(path, origin);
  if (operation.method === "GET") {
    appendQueryParameters(url, rest);
  }
  return Result.succeed({ url, rest });
};
