/**
 * Turns a raw `domain: action_name` event title into a sentence-case label,
 * for example `billing: payment_failed` becomes "Payment failed" and
 * `billing: renewed` becomes "Billing renewed". Other text is returned as is.
 */
export function formatEventLabel(raw: string): string {
  const match = /^([a-z][a-z0-9_-]*):\s*([a-z0-9_ -]+)$/.exec(raw.trim());
  if (!match) return raw;
  const [, domain, rawAction] = match;
  const action = rawAction.replaceAll("_", " ").trim();
  const label = action.includes(" ") ? action : `${domain} ${action}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}
