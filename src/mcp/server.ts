import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { STATUSES, UNITS } from "../internals/model";
import { runTool, type ToolPayload } from "./dispatch";

export type McpEndpoint = {
  port: number;
  close(): Promise<void>;
};

const bookPath = z.string().optional().describe("Book folder. Defaults to BOOKWRITER_DEFAULT_BOOK.");

export function mcpPort(value: string | undefined): number {
  if (!value) return 8737;
  const port = Number(value);
  if (!wholePort(port)) throw new Error("BOOKWRITER_MCP_PORT must be a port number.");
  return port;
}

export function chosenPort(value: string | undefined, exit: (code: number) => never = process.exit): number {
  try {
    return mcpPort(value);
  } catch (error) {
    console.error(String(error));
    return exit(1);
  }
}

function wholePort(port: number): boolean {
  return Number.isInteger(port) && port >= 0 && port <= 65535;
}

export async function startMcp(options: { token: string; port: number }): Promise<McpEndpoint> {
  const http = createServer((req, res) => {
    void handle(req, res, options.token);
  });
  await listen(http, options.port);
  return {
    port: boundPort(http),
    close: () => closeServer(http),
  };
}

async function handle(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
  if (!bearerOk(req, token)) {
    sendJson(res, 401, { ok: false, error: { code: "unauthorized", message: "Bearer token rejected." } });
    return;
  }
  if (!mcpPath(req.url)) {
    sendJson(res, 404, { ok: false, error: { code: "not_found", message: "The MCP endpoint is /mcp." } });
    return;
  }
  const server = createBookServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  await transport.handleRequest(req, res);
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
}

function createBookServer(): McpServer {
  const server = new McpServer({ name: "bookwriter", version: "0.1.0" });
  registerReads(server);
  registerWrites(server);
  return server;
}

function registerReads(server: McpServer): void {
  server.registerTool(
    "list_nodes",
    {
      description: "List the manuscript in tree order. Uses the open editor when Bookwriter is running, otherwise the files on disk.",
      inputSchema: { book_path: bookPath },
      annotations: { readOnlyHint: true },
    },
    (args) => perform("list_nodes", args),
  );
  server.registerTool(
    "get_place",
    {
      description: "The caret in the open editor: node, line, paragraph, and the sentences before and after it. { open: false } when Bookwriter is not open for this book.",
      inputSchema: { book_path: bookPath },
      annotations: { readOnlyHint: true },
    },
    (args) => perform("get_place", args),
  );
  server.registerTool(
    "read_node",
    {
      description:
        "Frontmatter, body, and the content hash of one node. The hash is the SHA-256 of the canonical frontmatter and body, and it is the expected_hash edit_node checks. Unsaved editor text is included when Bookwriter is open.",
      inputSchema: { node_id: z.string(), book_path: bookPath },
      annotations: { readOnlyHint: true },
    },
    (args) => perform("read_node", args),
  );
  server.registerTool(
    "search_book",
    {
      description: "Search manuscript nodes. Set regex to true to treat query as a regular expression. scope limits the search to one node id. The trash is skipped unless it is the scope.",
      inputSchema: {
        query: z.string(),
        scope: z.string().optional(),
        regex: z.boolean().optional(),
        book_path: bookPath,
      },
      annotations: { readOnlyHint: true },
    },
    (args) => perform("search_book", args),
  );
}

function registerWrites(server: McpServer): void {
  server.registerTool(
    "edit_node",
    {
      description:
        "Change a section when expected_hash still matches the hash read_node returned. That hash is the SHA-256 of the canonical frontmatter and body. Pass body, a list of edits, or frontmatter; frontmatter may accompany a body or edits. frontmatter changes only the named fields (title, synopsis, status, role, unit) and leaves every other field, including its canonical text. id cannot be changed. Each edit replaces the first match unless replace_all is true, which replaces every non-overlapping match. A search that matches nothing is an error either way. Refused when Bookwriter is closed. A conflict returns the current hash and does not change the section. Cmd-Z in Bookwriter undoes a landed edit, including a frontmatter change.",
      inputSchema: {
        node_id: z.string(),
        expected_hash: z.string().describe("The hash read_node returned. It covers the canonical frontmatter and body."),
        body: z.string().optional(),
        edits: z
          .array(
            z.object({
              search: z.string(),
              replace: z.string(),
              regex: z.boolean().optional().describe("Treat search as a regular expression."),
              replace_all: z
                .boolean()
                .optional()
                .describe("Replace every non-overlapping match. Defaults to false, which replaces the first match only."),
            }),
          )
          .optional(),
        frontmatter: z
          .strictObject({
            title: z.string().optional().describe("Section title."),
            synopsis: z.string().optional().describe("Outline synopsis."),
            status: z.enum(STATUSES).optional().describe("idea, draft, revise, or done."),
            role: z.enum(["front", "body"]).optional().describe("front matter or body."),
            unit: z.enum(UNITS).optional().describe("part, chapter, section, or text."),
          })
          .optional()
          .describe("Fields to change. Omitted fields stay, including their canonical text. id cannot be changed."),
        reason: z.string().optional(),
        book_path: bookPath,
      },
    },
    (args) => perform("edit_node", args),
  );
  server.registerTool(
    "archive_node",
    {
      description: "Snapshot a node into .bookwriter/archive/ with metadata. Uses the unsaved buffer when the node is dirty. Refused when Bookwriter is closed.",
      inputSchema: { node_id: z.string(), label: z.string(), book_path: bookPath },
    },
    (args) => perform("archive_node", args),
  );
  server.registerTool(
    "save",
    {
      description:
        "Write dirty edits to disk. Pass node_id to save one section; omit it to save every dirty node in the open book. Succeeds when nothing is dirty. Refused when Bookwriter is closed.",
      inputSchema: { node_id: z.string().optional(), book_path: bookPath },
    },
    (args) => perform("save", args),
  );
}

async function perform(name: string, args: Record<string, unknown>) {
  try {
    return payload(await runTool(name, args));
  } catch (error) {
    return payload({ ok: false, error: { code: "bad_request", message: String(error) } });
  }
}

function payload(body: ToolPayload) {
  const text = JSON.stringify(body.ok ? body.result : body.error, null, 2);
  return { content: [{ type: "text" as const, text }], isError: !body.ok };
}

export function mcpPath(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith("/mcp");
}

function bearerOk(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  return header === `Bearer ${token}`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

function listen(server: ReturnType<typeof createServer>, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

export function portOf(address: string | { port: number } | null): number {
  if (!address || typeof address !== "object") throw new Error("The MCP server has no port.");
  return address.port;
}

function boundPort(server: ReturnType<typeof createServer>): number {
  return portOf(server.address());
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
