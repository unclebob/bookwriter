import { chosenPort, startMcp } from "./server";

const token = process.env.BOOKWRITER_MCP_TOKEN;
if (!token) {
  console.error("Set BOOKWRITER_MCP_TOKEN before starting the Bookwriter MCP server.");
  process.exit(1);
}

const endpoint = await startMcp({ token, port: chosenPort(process.env.BOOKWRITER_MCP_PORT) });
console.log(`Bookwriter MCP listening on http://127.0.0.1:${endpoint.port}/mcp`);
