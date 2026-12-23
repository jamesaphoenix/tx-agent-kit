export function extractRawSearch(url: string): string {
  const queryIndex = url.indexOf("?");
  if (queryIndex < 0) return "";
  const hashIndex = url.indexOf("#", queryIndex);
  return hashIndex < 0
    ? url.slice(queryIndex + 1)
    : url.slice(queryIndex + 1, hashIndex);
}

export function buildOAuthQuery(search: {
  readonly response_type?: string | undefined;
  readonly client_id?: string | undefined;
  readonly redirect_uri?: string | undefined;
  readonly scope?: string | undefined;
  readonly state?: string | undefined;
  readonly code_challenge?: string | undefined;
  readonly code_challenge_method?: string | undefined;
  readonly resource?: string | undefined;
  readonly consent_code?: string | undefined;
  readonly sig?: string | undefined;
  readonly exp?: string | undefined;
}): string {
  const params = new URLSearchParams();
  const entries: ReadonlyArray<readonly [string, string | undefined]> = [
    ["response_type", search.response_type],
    ["client_id", search.client_id],
    ["redirect_uri", search.redirect_uri],
    ["scope", search.scope],
    ["state", search.state],
    ["code_challenge", search.code_challenge],
    ["code_challenge_method", search.code_challenge_method],
    ["resource", search.resource],
    ["consent_code", search.consent_code],
    ["sig", search.sig],
    ["exp", search.exp],
  ];
  for (const [key, value] of entries) {
    if (value !== undefined) params.set(key, value);
  }
  return params.toString();
}
