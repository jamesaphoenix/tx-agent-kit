import type { Settings } from "@tx-agent-kit/runtime";

export function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

/**
 * The address a caller is limited by. Every proxy adds the address it was called from to the end of
 * x-forwarded-for, so the caller's is as many places from the end as there are proxies. What stands
 * before it came with the request, and can be made up.
 */
export function clientIpKey(
  request: Request,
  { TRUST_PROXY = 0 }: Pick<Settings, "TRUST_PROXY">,
  remoteAddress = "local",
): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",") ?? [];
  return normalizeIp(forwarded[forwarded.length - TRUST_PROXY]?.trim() || remoteAddress);
}
