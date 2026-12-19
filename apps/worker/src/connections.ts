/** Binding aliases for one physical database share a single LISTEN session. */
export function groupShardConnections(urls: Readonly<Record<string, string>>) {
  const groups = new Map<
    string,
    { connectionString: string; databaseIds: string[] }
  >();
  for (const [databaseId, connectionString] of Object.entries(urls)) {
    const url = new URL(connectionString);
    const key = `${url.hostname}:${url.port || "5432"}${url.pathname}:${url.username}:${url.searchParams.get("options") ?? ""}`;
    const group = groups.get(key);
    if (group) group.databaseIds.push(databaseId);
    else groups.set(key, { connectionString, databaseIds: [databaseId] });
  }
  return [...groups.values()];
}
