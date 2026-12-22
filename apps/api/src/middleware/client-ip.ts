import type { Settings } from "@tx-agent-kit/runtime";

export function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

/** The address a caller is rate limited by. Proxy headers count only when TRUST_PROXY is "true". */
export function clientIpKey(
  request: Request,
  { TRUST_PROXY }: Pick<Settings, "TRUST_PROXY">,
  remoteAddress?: string,
): string {
  if (TRUST_PROXY === "true") {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const hops = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const rightmost = hops.at(-1);
      if (rightmost) return normalizeIp(rightmost);
    }
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) return normalizeIp(realIp);
  }
  if (remoteAddress && remoteAddress.trim().length > 0) {
    return normalizeIp(remoteAddress);
  }
  return "local";
}
