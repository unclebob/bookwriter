import type { DirEntry, Fs } from "../internals/book";
import { baseName, parentPath } from "../internals/path";

/** A filesystem that only serves the files it was given. Writes throw. */
export function memoryFs(files: Map<string, string>): Fs {
  const stored = new Map([...files].map(([path, text]) => [stripSlash(path), text]));
  const directories = impliedDirectories(stored);
  return {
    readText: (path) => readStored(stored, path),
    readBytes: () => Promise.reject(new Error("A book image has no picture bytes.")),
    stat: (path) => Promise.reject(new Error(`A book image has no stamp for ${path}`)),
    writeText: (path) => Promise.reject(new Error(`A book image cannot be written: ${path}`)),
    readDir: (path) => listStored(stored, directories, path),
    rename: () => Promise.reject(new Error("A book image cannot be renamed.")),
    moveFile: () => Promise.reject(new Error("A book image cannot be moved.")),
    canonicalize: (path) => Promise.resolve(stripSlash(path)),
    mkdir: (path) => Promise.reject(new Error(`A book image cannot grow a folder: ${path}`)),
    remove: (path) => Promise.reject(new Error(`A book image cannot remove ${path}`)),
  };
}

function stripSlash(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.length ? trimmed : "/";
}

function impliedDirectories(files: Map<string, string>): Set<string> {
  const directories = new Set<string>();
  for (const path of files.keys()) addParents(directories, path);
  return directories;
}

function addParents(directories: Set<string>, path: string): void {
  let parent = parentPath(path);
  while (parent !== "/" && !directories.has(parent)) {
    directories.add(parent);
    parent = parentPath(parent);
  }
}

function readStored(files: Map<string, string>, path: string): Promise<string> {
  const text = files.get(stripSlash(path));
  if (text === undefined) return Promise.reject(new Error(`ENOENT: ${path}`));
  return Promise.resolve(text);
}

function listStored(files: Map<string, string>, directories: Set<string>, path: string): Promise<DirEntry[]> {
  const dir = stripSlash(path);
  if (!directories.has(dir)) return Promise.reject(new Error(`ENOENT: ${path}`));
  const names = new Map<string, "file" | "dir">();
  for (const file of files.keys()) {
    if (parentPath(file) === dir) names.set(baseName(file), "file");
  }
  for (const folder of directories) {
    if (parentPath(folder) === dir) names.set(baseName(folder), "dir");
  }
  return Promise.resolve([...names].map(([name, kind]) => ({ name, kind })));
}
