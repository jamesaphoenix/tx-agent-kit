const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export interface LocalhostUrlOptions {
  readonly requireHttp?: boolean;
  readonly allowCredentials?: boolean;
}

/** Check whether a URL or URL string targets a local loopback host. */
export function isLocalhostUrl(
  input: string | URL,
  options?: LocalhostUrlOptions,
): boolean {
  let url: URL;
  try {
    url = typeof input === "string" ? new URL(input) : input;
  } catch {
    return false;
  }
  if (!LOCALHOST_HOSTS.has(url.hostname)) return false;
  if (options?.requireHttp && url.protocol !== "http:") return false;
  if (
    options?.allowCredentials === false &&
    (url.username !== "" || url.password !== "")
  )
    return false;
  return true;
}
