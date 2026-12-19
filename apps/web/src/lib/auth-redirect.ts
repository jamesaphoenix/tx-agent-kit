export function localReturnTo(value: string | null, origin: string) {
  if (!value) return "/org";
  try {
    const url = new URL(value, origin);
    return value.startsWith("/") && url.origin === origin
      ? url.pathname + url.search + url.hash
      : "/org";
  } catch {
    return "/org";
  }
}
