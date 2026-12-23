// The MCP server as a command, for a coding agent that starts it itself. It ends when the agent
// closes stdin. The API serves the same tools over HTTP, at /mcp.
import { startMcpStdioServer } from "./stdio";

await startMcpStdioServer(process.env);
// Stdout is for the agent only.
console.error("The MCP server is ready on stdin and stdout.");
