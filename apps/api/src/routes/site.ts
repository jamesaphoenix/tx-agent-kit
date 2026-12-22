import { pageKind } from "@tx-agent-kit/config";
import type { AppEnv } from "@tx-agent-kit/runtime";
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

async function readSafeFile(
  assetsDir: string,
  relativePath: string,
  headOnly: boolean,
): Promise<{
  readonly bytes: Buffer<ArrayBuffer> | null;
  readonly size: number;
  readonly filePath: string;
} | null> {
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
  } catch {
    return null;
  }
}

/** The blog used to live at /journal. */
export function redirectOldBlog(url: URL): Response | undefined {
  if (url.pathname !== "/journal" && !url.pathname.startsWith("/journal/")) {
    return undefined;
  }
  const location = url.pathname.replace(/^\/journal/, "/blog") + url.search;
  return new Response(null, { status: 308, headers: { location } });
}

/** Everything outside the API, public email links and OAuth metadata belongs to the web app. */
export const isSiteRequest = (url: URL): boolean =>
  !url.pathname.startsWith("/api/") &&
  !url.pathname.startsWith("/.well-known/") &&
  url.pathname !== "/v1/email/feedback";

/** Serves web files and pages, 404s unknown paths and keeps app pages out of search results. */
export async function handleSite(
  request: Request,
  url: URL,
  env: Pick<AppEnv, "ASSETS_DIR">,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "GET, HEAD", "content-type": "text/plain" },
    });
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad Request", {
      status: 400,
      headers: { "content-type": "text/plain" },
    });
  }

  if (
    decodedPath.includes("\0") ||
    decodedPath.includes("\\") ||
    decodedPath.split("/").includes("..")
  ) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "content-type": "text/plain" },
    });
  }

  const assetsDir = resolve(env.ASSETS_DIR ?? resolve("apps/web/dist"));
  const page = pageKind(decodedPath);
  const isAsset = STATIC_ASSET_EXT_RE.test(decodedPath);
  const trimmedPath = decodedPath.length > 1 ? decodedPath.replace(/\/$/, "") : decodedPath;
  if (!page && !isAsset) {
    return new Response("Page not found", {
      status: 404,
      headers: {
        "content-type": "text/plain",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const headOnly = request.method === "HEAD";

  if (isAsset) {
    const rel = decodedPath.replace(/^\/+/, "");
    const file = await readSafeFile(assetsDir, rel, headOnly);
    if (file) {
      const isHtml = extname(file.filePath).toLowerCase() === ".html";
      const headers = new Headers({
        "content-type": contentTypeFor(file.filePath),
        "content-length": String(file.size),
        "cache-control": decodedPath.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "public, max-age=300",
        "x-content-type-options": "nosniff",
      });
      if (isHtml) {
        headers.set("referrer-policy", "strict-origin-when-cross-origin");
        headers.set("x-frame-options", "DENY");
      }
      return new Response(headOnly ? null : file.bytes, {
        status: 200,
        headers,
      });
    }
    if (page !== "app") {
      return new Response("Page not found", {
        status: 404,
        headers: {
          "content-type": "text/plain",
          "x-content-type-options": "nosniff",
        },
      });
    }
  }

  // Serve pre-rendered public page if present, otherwise SPA index.html fallback.
  let file: {
    readonly bytes: Buffer<ArrayBuffer> | null;
    readonly size: number;
    readonly filePath: string;
  } | null = null;
  if (page === "public" && trimmedPath !== "/") {
    const pageRel = trimmedPath.replace(/^\/+/, "");
    file = await readSafeFile(assetsDir, `${pageRel}/index.html`, headOnly);
  }
  if (!file) {
    file = await readSafeFile(assetsDir, "index.html", headOnly);
  }
  if (!file) {
    return new Response("Frontend assets not built", {
      status: 404,
      headers: {
        "content-type": "text/plain",
        "x-content-type-options": "nosniff",
      },
    });
  }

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
  return new Response(headOnly ? null : file.bytes, {
    status: 200,
    headers,
  });
}
