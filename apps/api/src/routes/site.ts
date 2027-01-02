import { pageKind } from "@tx-agent-kit/config";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { failure } from "@tx-agent-kit/runtime/errors";
import { Option, Predicate, Schema } from "effect";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const STATIC_ASSET_EXT_RE =
  /\.(html|js|mjs|css|json|png|jpe?g|webp|gif|svg|ico|woff2?|xml|txt)$/i;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function contentTypeFor(filePath: string): string {
  return (
    CONTENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream"
  );
}

const decodePath = Schema.decodeOption(Schema.StringFromUriComponent);

/** What the file system answers for an address that a visitor made up. */
const NO_SUCH_FILE = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG"]);
const isNoSuchFile = <Thrown>(error: Thrown): boolean =>
  Predicate.hasProperty(error, "code") && NO_SUCH_FILE.has(String(error.code));

interface SafeFile {
  readonly bytes: Buffer<ArrayBuffer> | null;
  readonly size: number;
  readonly filePath: string;
}

async function readSafeFile(
  assetsDir: string,
  relativePath: string,
  headOnly: boolean,
): Promise<SafeFile | null> {
  const candidate = resolve(assetsDir, relativePath);
  if (candidate !== assetsDir && !candidate.startsWith(assetsDir + sep)) {
    return null;
  }
  try {
    const info = await stat(candidate);
    if (!info.isFile()) return null;
    const [realRoot, realCandidate] = await Promise.all([
      realpath(assetsDir),
      realpath(candidate),
    ]);
    if (!realCandidate.startsWith(realRoot + sep)) return null;
    if (headOnly) {
      return { bytes: null, size: info.size, filePath: realCandidate };
    }
    const data = await readFile(realCandidate);
    return { bytes: data, size: data.byteLength, filePath: realCandidate };
  } catch (error) {
    if (isNoSuchFile(error)) return null;
    throw error;
  }
}

const textResponse = (
  body: string,
  status: number,
  extraHeaders?: Record<string, string>,
): Response =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain", ...extraHeaders },
  });

const notFoundResponse = (): Response =>
  textResponse("Page not found", 404, { "x-content-type-options": "nosniff" });

type SitePageKind = ReturnType<typeof pageKind>;

function resolveRequestPath(
  pathname: string,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly response: Response } {
  const decoded = decodePath(pathname);
  if (Option.isNone(decoded)) {
    return { ok: false, response: textResponse("Bad Request", 400) };
  }
  const path = decoded.value;
  if (path.includes("\0") || path.includes("\\") || path.split("/").includes("..")) {
    return { ok: false, response: textResponse("Forbidden", 403) };
  }
  return { ok: true, path };
}

function buildAssetResponse(file: SafeFile, decodedPath: string, headOnly: boolean): Response {
  const headers = new Headers({
    "content-type": contentTypeFor(file.filePath),
    "content-length": String(file.size),
    "cache-control": decodedPath.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=300",
    "x-content-type-options": "nosniff",
  });
  if (extname(file.filePath).toLowerCase() === ".html") {
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    headers.set("x-frame-options", "DENY");
  }
  return new Response(headOnly ? null : file.bytes, { status: 200, headers });
}

async function serveStaticAsset(
  assetsDir: string,
  decodedPath: string,
  page: SitePageKind,
  headOnly: boolean,
): Promise<Response | null> {
  const rel = decodedPath.replace(/^\/+/, "");
  const file = await readSafeFile(assetsDir, rel, headOnly);
  if (file) return buildAssetResponse(file, decodedPath, headOnly);
  return page === "app" ? null : notFoundResponse();
}

async function resolveHtmlFile(
  assetsDir: string,
  page: SitePageKind,
  decodedPath: string,
  headOnly: boolean,
): Promise<SafeFile> {
  const trimmedPath = decodedPath.length > 1 ? decodedPath.replace(/\/$/, "") : decodedPath;
  if (page === "public" && trimmedPath !== "/") {
    const prerendered = await readSafeFile(
      assetsDir,
      `${trimmedPath.replace(/^\/+/, "")}/index.html`,
      headOnly,
    );
    if (prerendered) return prerendered;
  }
  const fallback = await readSafeFile(assetsDir, "index.html", headOnly);
  if (!fallback) {
    throw failure("unavailable", `There is no index.html in ${assetsDir}. Build the web app first.`);
  }
  return fallback;
}

function buildHtmlResponse(file: SafeFile, page: SitePageKind, headOnly: boolean): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-length": String(file.size),
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
  });
  if (page === "app") {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return new Response(headOnly ? null : file.bytes, { status: 200, headers });
}

/** Everything outside the API, MCP and the OAuth metadata belongs to the web app. */
export const isSiteRequest = ({ pathname }: URL): boolean =>
  !/^\/(?:api|v1|\.well-known|mcp)(?:\/|$)/.test(pathname);

/** Serves web files and pages, 404s unknown paths and keeps app pages out of search results. */
export async function handleSite(
  request: Request,
  url: URL,
  env: Pick<AppEnv, "ASSETS_DIR">,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse("Method not allowed", 405, { allow: "GET, HEAD" });
  }
  const resolved = resolveRequestPath(url.pathname);
  if (!resolved.ok) return resolved.response;

  const decodedPath = resolved.path;
  const page = pageKind(decodedPath);
  const isAsset = STATIC_ASSET_EXT_RE.test(decodedPath);
  if (!page && !isAsset) return notFoundResponse();

  const assetsDir = resolve(env.ASSETS_DIR ?? resolve("apps/web/dist"));
  const headOnly = request.method === "HEAD";
  if (isAsset) {
    const assetResponse = await serveStaticAsset(assetsDir, decodedPath, page, headOnly);
    if (assetResponse) return assetResponse;
  }

  const htmlFile = await resolveHtmlFile(assetsDir, page, decodedPath, headOnly);
  return buildHtmlResponse(htmlFile, page, headOnly);
}
