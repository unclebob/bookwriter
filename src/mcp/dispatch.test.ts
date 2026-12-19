import { mkdtemp, mkdir, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closedEditing, optionalString, parseRecord, pidAlive, runTool } from "./dispatch";

describe("bridge record", () => {
  it("rejects a record that is missing a field and accepts a complete one", () => {
    expect(parseRecord("not json")).toBeNull();
    expect(parseRecord("null")).toBeNull();
    expect(parseRecord("{}")).toBeNull();
    expect(parseRecord('{"port":"1","token":"t","pid":1,"bookRoot":"/b"}')).toBeNull();
    expect(parseRecord('{"port":1,"token":1,"pid":1,"bookRoot":"/b"}')).toBeNull();
    expect(parseRecord('{"port":1,"token":"t","pid":"1","bookRoot":"/b"}')).toBeNull();
    expect(parseRecord('{"port":1,"token":"t","pid":1,"bookRoot":1}')).toBeNull();
    expect(parseRecord('{"port":1,"token":"t","pid":1,"bookRoot":"/b"}')).toEqual({
      port: 1,
      token: "t",
      pid: 1,
      bookRoot: "/b",
    });
  });

  it("says the editor is closed when the bridge host is built from disk", () => {
    expect(closedEditing()).toBe(false);
  });

  it("knows whether a process id is alive", () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2_000_000_000)).toBe(false);
  });

  it("ignores an empty book path and keeps a real one", () => {
    expect(optionalString("")).toBeNull();
    expect(optionalString(1)).toBeNull();
    expect(optionalString("/book")).toBe("/book");
  });
});

describe("closed and broken bridges", () => {
  it("reads the disk when the recorded process is ours but nothing answers the port", async () => {
    const root = await mkdtemp(join(tmpdir(), "bookwriter-dead-port-"));
    await mkdir(join(root, "manuscript"), { recursive: true });
    await mkdir(join(root, ".bookwriter"));
    await writeFile(join(root, "book.yaml"), "title: Dead\n");
    await writeFile(
      join(root, ".bookwriter", "bridge.json"),
      JSON.stringify({ port: 1, token: "t", pid: process.pid, bookRoot: root, startedAt: "2020-01-01T00:00:00Z" }),
    );
    const listed = await runTool("list_nodes", { book_path: root });
    expect(listed.ok).toBe(true);
    const refused = await runTool("edit_node", { book_path: root, node_id: "x", expected_hash: "y", body: "z" });
    expect(refused.error?.code).toBe("closed");
    const save = await runTool("save", { book_path: root });
    expect(save.error?.code).toBe("closed");
    expect(save.error?.message).toContain("save is refused");
  });

  it("does not trust a ping whose body has no result", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const root = await mkdtemp(join(tmpdir(), "bookwriter-empty-ping-"));
    await mkdir(join(root, "manuscript"), { recursive: true });
    await mkdir(join(root, ".bookwriter"));
    await writeFile(join(root, "book.yaml"), "title: EmptyPing\n");
    await writeFile(
      join(root, ".bookwriter", "bridge.json"),
      JSON.stringify({ port, token: "t", pid: process.pid, bookRoot: root, startedAt: "2020-01-01T00:00:00Z" }),
    );
    const refused = await runTool("edit_node", { book_path: root, node_id: "x", expected_hash: "y", body: "z" });
    expect(refused.error?.code).toBe("closed");
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("does not trust a ping that says pong with a failure status", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"result":{"pong":true}}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const root = await mkdtemp(join(tmpdir(), "bookwriter-bad-ping-"));
    await mkdir(join(root, "manuscript"), { recursive: true });
    await mkdir(join(root, ".bookwriter"));
    await writeFile(join(root, "book.yaml"), "title: Ping\n");
    await writeFile(
      join(root, ".bookwriter", "bridge.json"),
      JSON.stringify({ port, token: "t", pid: process.pid, bookRoot: root, startedAt: "2020-01-01T00:00:00Z" }),
    );
    const refused = await runTool("edit_node", { book_path: root, node_id: "x", expected_hash: "y", body: "z" });
    expect(refused.error?.code).toBe("closed");
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("reports a bridge that answers and then refuses the tool", async () => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const message = JSON.parse(body) as { method?: string };
        if (message.method === "ping") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"ok":true,"result":{"pong":true}}');
          return;
        }
        res.writeHead(500, { "content-type": "application/json" });
        res.end('{"ok":false}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const root = await realpath(await mkdtemp(join(tmpdir(), "bookwriter-bridge-500-")));
    await mkdir(join(root, "manuscript"), { recursive: true });
    await mkdir(join(root, ".bookwriter"));
    await writeFile(join(root, "book.yaml"), "title: Down\n");
    await writeFile(
      join(root, ".bookwriter", "bridge.json"),
      JSON.stringify({ port, token: "t", pid: process.pid, bookRoot: root, startedAt: "2020-01-01T00:00:00Z" }),
    );
    const refused = await runTool("edit_node", { book_path: root, node_id: "x", expected_hash: "y", body: "z" });
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("unavailable");
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
});
