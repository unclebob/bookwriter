import { mkdtemp, readFile, realpath, writeFile, access } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { serializeSection } from "../internals/model";
import { startMcp, type McpEndpoint } from "./server";

const TOKEN = "mcp-test-token";
const open: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  while (open.length) {
    const endpoint = open.pop();
    if (endpoint) await endpoint.close();
  }
});

describe("mcp port", () => {
  it("uses 8737 when unset and rejects a port that is not a whole number", async () => {
    const { chosenPort, mcpPort, portOf } = await import("./server");
    expect(mcpPort(undefined)).toBe(8737);
    expect(mcpPort("8737")).toBe(8737);
    expect(mcpPort("0")).toBe(0);
    expect(mcpPort("65535")).toBe(65535);
    expect(() => mcpPort("nope")).toThrow(/port number/);
    expect(() => mcpPort("-1")).toThrow(/port number/);
    expect(() => mcpPort("65536")).toThrow(/port number/);
    const exit = (code: number): never => {
      throw new Error(`exit ${code}`);
    };
    expect(chosenPort(undefined, exit)).toBe(8737);
    expect(() => chosenPort("nope", exit)).toThrow("exit 1");
    expect(portOf({ port: 4 })).toBe(4);
    expect(() => portOf(null)).toThrow(/no port/);
    expect(() => portOf("pipe")).toThrow(/no port/);
    const { mcpPath } = await import("./server");
    expect(mcpPath(undefined)).toBe(false);
    expect(mcpPath("/mcp")).toBe(true);
    expect(mcpPath("/nope")).toBe(false);
  });
});

describe("Bookwriter MCP", () => {
  it("rejects a missing bearer token and lists the manuscript tools with one", async () => {
    const mcp = await listen();
    const bare = await fetch(`http://127.0.0.1:${mcp.port}/mcp`, {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(bare.status).toBe(401);
    expect(await bare.json()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    const missing = await fetch(`http://127.0.0.1:${mcp.port}/nope`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, accept: "application/json, text/event-stream" },
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, error: { code: "not_found" } });
    const client = await connect(mcp.port);
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
      "archive_node",
      "edit_node",
      "get_place",
      "list_nodes",
      "read_node",
      "save",
      "search_book",
    ]);
    const listed = Object.fromEntries(tools.tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint]));
    expect(listed.list_nodes).toBe(true);
    expect(listed.get_place).toBe(true);
    expect(listed.read_node).toBe(true);
    expect(listed.search_book).toBe(true);
    expect(listed.edit_node).not.toBe(true);
    expect(listed.save).not.toBe(true);
    const editTool = tools.tools.find((tool) => tool.name === "edit_node");
    expect(editTool?.description ?? "").toContain("frontmatter");
    expect(editTool?.description ?? "").toContain("replace_all");
    const schema = JSON.stringify(editTool?.inputSchema);
    expect(schema).toContain("replace_all");
    expect(schema).toContain("synopsis");
    const readTool = tools.tools.find((tool) => tool.name === "read_node");
    expect(readTool?.description ?? "").toContain("frontmatter");
    const gone = await tool(client, "list_nodes", { book_path: "/no/such/bookwriter-folder" });
    expect(gone.isError).toBe(true);
    expect(gone.text).toContain("ENOENT");
    await client.close();
  });

  it("routes two open books to their own bridges", async () => {
    const alpha = await book("Alpha");
    const beta = await book("Beta");
    const alphaBridge = await fakeBridge((body) => bridgeAnswer(body, "alpha"));
    const betaBridge = await fakeBridge((body) => bridgeAnswer(body, "beta"));
    await publish(alpha.root, alphaBridge);
    await publish(beta.root, betaBridge);
    const mcp = await listen();
    const client = await connect(mcp.port);

    const listed = await call(client, "list_nodes", { book_path: alpha.root });
    expect(listed.node_id).toBe("alpha");
    const other = await call(client, "list_nodes", { book_path: beta.root });
    expect(other.node_id).toBe("beta");
    expect(alphaBridge.bodies.some((body) => body.includes("beta"))).toBe(false);

    const edited = await call(client, "edit_node", {
      book_path: alpha.root,
      node_id: "inward",
      expected_hash: "hash-1",
      body: "Next.",
      reason: "tighten",
    });
    expect(edited.node_id).toBe("alpha");
    expect(alphaBridge.bodies.at(-1)).toContain("expected_hash");
    expect(alphaBridge.bodies.at(-1)).not.toContain(beta.root);
    expect(betaBridge.calls).toBe(1);

    const conflict = await tool(client, "edit_node", {
      book_path: alpha.root,
      node_id: "inward",
      expected_hash: "stale",
      body: "Nope.",
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.text).toContain("conflict");
    expect(conflict.text).toContain("hash-now");

    const place = await call(client, "get_place", { book_path: beta.root });
    expect(place.open).toBe(true);
    expect(place.node_id).toBe("beta");
    const read = await call(client, "read_node", { book_path: beta.root, node_id: "inward" });
    expect(read.node_id).toBe("beta");
    const found = await call(client, "search_book", { book_path: alpha.root, query: "inward" });
    expect(found.node_id).toBe("alpha");
    const archived = await call(client, "archive_node", { book_path: beta.root, node_id: "inward", label: "before" });
    expect(archived.node_id).toBe("beta");
    const saved = await call(client, "save", { book_path: alpha.root, node_id: "inward" });
    expect(saved.node_id).toBe("alpha");
    await client.close();
  });

  it("reads a closed book from disk and refuses writes without creating folders", async () => {
    const closed = await book("Closed");
    const section = join(closed.root, "manuscript", "010-inward.md");
    const before = await readFile(section, "utf8");
    const mcp = await listen();
    const previous = process.env.BOOKWRITER_DEFAULT_BOOK;
    process.env.BOOKWRITER_DEFAULT_BOOK = closed.root;
    try {
      const client = await connect(mcp.port);
      const listed = await call(client, "list_nodes", {});
      expect(listed.nodes).toEqual([
        expect.objectContaining({ node_id: "inward", title: "Inward", word_count: 4, file_path: "manuscript/010-inward.md" }),
      ]);
      const read = await call(client, "read_node", { node_id: "inward" });
      expect(read.body).toBe("A dependency points inward.\n");
      expect(typeof read.hash).toBe("string");
      const found = await call(client, "search_book", { query: "dependency" });
      expect(found.hits).toEqual([
        expect.objectContaining({ node_id: "inward", line: 1, snippet: "A dependency points inward." }),
      ]);
      const place = await call(client, "get_place", {});
      expect(place).toEqual({ open: false });
      const edit = await tool(client, "edit_node", { node_id: "inward", expected_hash: read.hash as string, body: "Changed.\n" });
      expect(edit.isError).toBe(true);
      expect(edit.text).toContain("closed");
      const front = await tool(client, "edit_node", {
        node_id: "inward",
        expected_hash: read.hash as string,
        frontmatter: { synopsis: "Nope" },
      });
      expect(front.isError).toBe(true);
      expect(front.text).toContain("closed");
      const archive = await tool(client, "archive_node", { node_id: "inward", label: "nope" });
      expect(archive.isError).toBe(true);
      expect(archive.text).toContain("archive_node is refused");
      const save = await tool(client, "save", { node_id: "inward" });
      expect(save.isError).toBe(true);
      expect(save.text).toContain("save is refused");
      expect(await readFile(section, "utf8")).toBe(before);
      await expect(access(join(closed.root, "manuscript", "trash"))).rejects.toThrow();

      const { symlink } = await import("node:fs/promises");
      await mkdirBookwriter(closed.root);
      await writeFile(join(closed.root, ".bookwriter", "other.json"), "{\"port\":1,\"token\":\"x\",\"pid\":1,\"bookRoot\":\"nope\"}");
      await symlink(join(closed.root, ".bookwriter", "other.json"), join(closed.root, ".bookwriter", "bridge.json"));
      const ignored = await call(client, "read_node", { node_id: "inward" });
      expect(ignored.body).toBe("A dependency points inward.\n");
      await client.close();
    } finally {
      restoreDefault(previous);
    }

    const stale = await book("Stale");
    await mkdirBookwriter(stale.root);
    await writeFile(
      join(stale.root, ".bookwriter", "bridge.json"),
      JSON.stringify({ port: 1, token: "dead", pid: 2_000_000_000, bookRoot: stale.root, startedAt: "2020-01-01T00:00:00Z" }),
    );
    const staleClient = await connect(mcp.port);
    const staleRead = await call(staleClient, "read_node", { book_path: stale.root, node_id: "inward" });
    expect(staleRead.body).toBe("A dependency points inward.\n");
    const staleEdit = await tool(staleClient, "edit_node", {
      book_path: stale.root,
      node_id: "inward",
      expected_hash: staleRead.hash,
      body: "Nope.\n",
    });
    expect(staleEdit.isError).toBe(true);
    expect(staleEdit.text).toContain("closed");
    await staleClient.close();

    const empty = await mkdtemp(join(tmpdir(), "bookwriter-empty-"));
    await writeFile(join(empty, "book.yaml"), "title: Empty\n");
    const client = await connect(mcp.port);
    const nodes = await call(client, "list_nodes", { book_path: empty });
    expect(nodes.nodes).toEqual([]);
    await expect(access(join(empty, "manuscript"))).rejects.toThrow();
    await client.close();
  });
});

function restoreDefault(previous: string | undefined): void {
  if (previous === undefined) delete process.env.BOOKWRITER_DEFAULT_BOOK;
  else process.env.BOOKWRITER_DEFAULT_BOOK = previous;
}

async function listen(): Promise<McpEndpoint> {
  const endpoint = await startMcp({ token: TOKEN, port: 0 });
  open.push(endpoint);
  return endpoint;
}

async function connect(port: number): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  });
  const client = new Client({ name: "bookwriter-test", version: "0.0.0" });
  await client.connect(transport);
  open.push({
    close: async () => {
      await client.close();
    },
  });
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await tool(client, name, args);
  expect(result.isError, result.text).toBeFalsy();
  return JSON.parse(result.text) as Record<string, unknown>;
}

async function tool(client: Client, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ text?: string }>;
  return { isError: Boolean(result.isError), text: content.map((item) => item.text ?? "").join("\n") };
}

async function book(title: string): Promise<{ root: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bookwriter-mcp-")));
  await writeFile(join(root, "book.yaml"), `title: ${title}\n`);
  const manuscript = join(root, "manuscript");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(manuscript);
  await writeFile(
    join(manuscript, "010-inward.md"),
    serializeSection(
      { id: "inward", title: "Inward", synopsis: "", status: "draft", role: "body", unit: "text" },
      "A dependency points inward.\n",
    ),
  );
  return { root };
}

type Fake = { port: number; token: string; bodies: string[]; calls: number; close(): Promise<void> };

async function fakeBridge(answer: (body: string) => string): Promise<Fake> {
  const token = `bridge-${Math.random().toString(16).slice(2)}`;
  const bodies: string[] = [];
  const fake: Fake = { port: 0, token, bodies, calls: 0, close: async () => undefined };
  const server = createServer((req, res) => collect(req, res, fake, answer));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  fake.port = address && typeof address === "object" ? address.port : 0;
  fake.close = () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  open.push(fake);
  return fake;
}

function collect(req: IncomingMessage, res: ServerResponse, fake: Fake, answer: (body: string) => string): void {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    if (req.headers.authorization !== `Bearer ${fake.token}`) {
      res.writeHead(401).end('{"ok":false}');
      return;
    }
    const message = JSON.parse(body) as { method?: string };
    if (message.method === "ping") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true,"result":{"pong":true}}');
      return;
    }
    fake.calls += 1;
    fake.bodies.push(body);
    res.writeHead(200, { "content-type": "application/json" }).end(answer(body));
  });
}

function bridgeAnswer(body: string, id: string): string {
  const message = JSON.parse(body) as { method?: string; params?: { expected_hash?: string } };
  if (message.params?.expected_hash === "stale") {
    return JSON.stringify({ ok: false, error: { code: "conflict", message: "The section changed since it was read.", hash: "hash-now" } });
  }
  return JSON.stringify({ ok: true, result: { node_id: id, open: true, hits: [{ node_id: id }], hash: "hash-1" } });
}

async function mkdirBookwriter(root: string): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, ".bookwriter"), { recursive: true });
}

async function publish(root: string, bridge: Fake): Promise<void> {
  await mkdirBookwriter(root);
  await writeFile(
    join(root, ".bookwriter", "bridge.json"),
    JSON.stringify({
      port: bridge.port,
      token: bridge.token,
      pid: process.pid,
      bookRoot: root,
      startedAt: new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
}
