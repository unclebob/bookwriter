import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { realpath } from "node:fs/promises";
import { loadBook, type Book } from "../internals/book";
import { answer, type LiveHost } from "../live/session";
import { nodeFs } from "../nodeFs";

export type ToolPayload = {
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string; hash?: string; warnings?: string[] };
};

type BridgeRecord = {
  port: number;
  token: string;
  pid: number;
  bookRoot: string;
};

const WRITES = new Set(["edit_node", "archive_node", "save"]);

export async function runTool(name: string, args: Record<string, unknown>): Promise<ToolPayload> {
  const root = await resolveBook(optionalString(args.book_path));
  const bridge = await liveBridge(root);
  if (WRITES.has(name)) return writeTool(name, bridge, args);
  if (name === "get_place") return placeTool(bridge, args);
  if (bridge) return forward(bridge, name, args);
  return readDisk(root, name, args);
}

export async function resolveBook(bookPath: string | null): Promise<string> {
  const path = bookPath || process.env.BOOKWRITER_DEFAULT_BOOK || "";
  if (!path) throw new Error("book_path is required when BOOKWRITER_DEFAULT_BOOK is unset.");
  return realpath(path);
}

async function writeTool(name: string, bridge: BridgeRecord | null, args: Record<string, unknown>): Promise<ToolPayload> {
  if (!bridge) return closed(name);
  return forward(bridge, name, args);
}

async function placeTool(bridge: BridgeRecord | null, args: Record<string, unknown>): Promise<ToolPayload> {
  if (!bridge) return { ok: true, result: { open: false } };
  return forward(bridge, "get_place", args);
}

function closed(name: string): ToolPayload {
  return {
    ok: false,
    error: {
      code: "closed",
      message: `Bookwriter is not open for this book. ${name} is refused.`,
    },
  };
}

async function readDisk(root: string, name: string, args: Record<string, unknown>): Promise<ToolPayload> {
  const book = await loadBook(nodeFs(), root, { write: false });
  return answer(diskHost(book), { method: name, params: toolParams(args) });
}

export function closedEditing(): boolean {
  return false;
}

function diskHost(book: Book): LiveHost {
  return {
    root: book.root,
    title: book.title,
    nodes: book.nodes,
    openId: null,
    editing: closedEditing(),
    view: null,
    dirty: new Set(),
    parkedState: () => null,
    setParkedState: () => undefined,
    fs: nodeFs(),
    onEdited: () => undefined,
    now: () => new Date().toISOString(),
  };
}

async function forward(bridge: BridgeRecord, name: string, args: Record<string, unknown>): Promise<ToolPayload> {
  const response = await postRpc(bridge, { method: name, params: toolParams(args) }, 5000);
  if (!response.ok) {
    return { ok: false, error: { code: "unavailable", message: `The book bridge answered ${response.status}.` } };
  }
  return (await response.json()) as ToolPayload;
}

function postRpc(record: BridgeRecord, body: unknown, timeout: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${record.port}/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${record.token}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
}

export async function liveBridge(root: string): Promise<BridgeRecord | null> {
  const path = join(root, ".bookwriter", "bridge.json");
  const record = await readRecord(path);
  if (!record || record.bookRoot !== root) return null;
  if (!pidAlive(record.pid)) return null;
  if (!(await ping(record))) return null;
  return record;
}

async function readRecord(path: string): Promise<BridgeRecord | null> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return null;
    return parseRecord(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

export function parseRecord(text: string): BridgeRecord | null {
  try {
    const value = JSON.parse(text) as Partial<BridgeRecord>;
    if (!value || typeof value.port !== "number" || typeof value.token !== "string") return null;
    if (typeof value.pid !== "number" || typeof value.bookRoot !== "string") return null;
    return { port: value.port, token: value.token, pid: value.pid, bookRoot: value.bookRoot };
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function ping(record: BridgeRecord): Promise<boolean> {
  try {
    const response = await postRpc(record, { method: "ping" }, 1000);
    if (!response.ok) return false;
    const body = (await response.json()) as { result?: { pong?: boolean } };
    if (!body.result) return false;
    return body.result.pong === true;
  } catch {
    return false;
  }
}

function toolParams(args: Record<string, unknown>): Record<string, unknown> {
  const params = { ...args };
  delete params.book_path;
  return params;
}

export function optionalString(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  return value;
}
