import { startMcp } from "./server";

const token = process.env.BOOKWRITER_MCP_TOKEN;
if (!token) {
  console.error("Set BOOKWRITER_MCP_TOKEN before starting the Bookwriter MCP server.");
  process.exit(1);
}

const port = portFrom(process.env.BOOKWRITER_MCP_PORT);
const endpoint = await startMcp({ token, port });
console.log(`Bookwriter MCP listening on http://127.0.0.1:${endpoint.port}/mcp`);

function portFrom(value: string | undefined): number {
  if (!value) return 8737;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error("BOOKWRITER_MCP_PORT must be a port number.");
    process.exit(1);
  }
  return port;
}
