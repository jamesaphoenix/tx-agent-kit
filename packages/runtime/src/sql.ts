/** Bind placeholders in the application raw-SQL subset, preserving literals and comments. */
export function parameterSql(source: string): string {
  let index = 0;
  return source.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\?/g,
    (token) => (token === "?" ? `$${++index}` : token),
  );
}
