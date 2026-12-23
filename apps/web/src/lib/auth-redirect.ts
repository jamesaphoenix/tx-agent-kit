/** Where to go after signing in: only an address of this site, and the dashboard otherwise. */
export function localReturnTo(value: string | null, origin: string) {
  if (value?.startsWith("/") && URL.canParse(value, origin)) {
    const url = new URL(value, origin);
    if (url.origin === origin) return url.pathname + url.search + url.hash;
  }
  return "/dashboard";
}
