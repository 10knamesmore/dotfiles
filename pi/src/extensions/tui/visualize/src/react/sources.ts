import { closeSync, constants, fstatSync, openSync, readSync, unwatchFile, watchFile } from "node:fs";
import { resolve } from "node:path";

export interface NvimSource {
  getSnapshot(): NvimLocation | null;
  subscribe(changed: () => void): () => void;
}
export interface LiveHost {
  invalidate(): void;
  nvim?: NvimSource;
}

const LOG_BYTES = 256 * 1024;
const MAX_SOURCES = 16;
const SOURCE_LIMIT = `A reply can watch up to ${MAX_SOURCES} sources`;

function readBytes(path: string, tail?: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw Error("expected a regular file");
    }
    if (!tail && stat.size > 4 * 1024 * 1024) {
      throw Error("file exceeds the 4 MiB reply limit");
    }
    const start = tail ? Math.max(0, stat.size - tail) : 0;
    const bytes = Buffer.alloc(stat.size - start);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, start + offset);
      if (!n) {
        break;
      }
      offset += n;
    }
    return bytes.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export function readText(path: string): string {
  return readBytes(path).toString("utf8");
}

// Reopen the bounded tail on every change. This also covers rotation, truncation and split writes.
function readLog(path: string, lines: number) {
  const bytes = readBytes(path, LOG_BYTES + 1);
  let end = bytes.length;
  if (bytes.at(-1) === 10) {
    end--;
  }
  while (lines && end > 0) {
    end = bytes.lastIndexOf(10, end - 1);
    lines--;
  }
  let start = lines ? 0 : end + 1;
  if (!start && bytes.length > LOG_BYTES) {
    // The extra byte distinguishes a record boundary from a partial first line.
    const newline = bytes.indexOf(10);
    start = newline < 0 || newline === bytes.length - 1 ? 1 : newline + 1;
    while ((bytes[start] & 0xc0) === 0x80) {
      start++;
    }
  }
  const text = new TextDecoder().decode(bytes.subarray(start), { stream: true });
  const records = text.split(/\r?\n/);
  if (records.at(-1) === "") {
    records.pop();
  }
  return JSON.stringify({ value: records, truncated: start > 0 });
}

// Node shares a StatWatcher across the process. Fan out its events without adding one listener per chart.
const files = new Map<string, { listeners: Set<() => void>; stop(): void }>();
function watchPath(path: string, changed: () => void) {
  let file = files.get(path);
  if (!file) {
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) {
        listener();
      }
    };
    // Watch the path across atomic replacements and even while the file or directory is missing.
    watchFile(path, { interval: 200, persistent: false, bigint: true }, notify);
    file = { listeners, stop: () => unwatchFile(path, notify) };
    files.set(path, file);
  }
  file.listeners.add(changed);
  return () => {
    file.listeners.delete(changed);
    if (file.listeners.size) {
      return;
    }
    file.stop();
    files.delete(path);
  };
}

/** Each VM owns its subscriptions. Only keys with committed React listeners survive a render. */
export function liveSources(cwd: string, host?: LiveHost) {
  const active = new Map<string, () => void>();
  const dirty = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  function listen(key: string, path?: string) {
    if (!host || active.has(key)) {
      return;
    }
    // A render can replace every source. The previous subscriptions stay live until React commits.
    if (active.size >= 2 * MAX_SOURCES) {
      throw Error(SOURCE_LIMIT);
    }
    const changed = () => {
      if (active.get(key) !== stop) {
        return;
      }
      dirty.add(key);
      timer ??= setTimeout(() => {
        timer = undefined;
        host.invalidate();
      }, 40).unref();
    };
    const stop = path === undefined ? host.nvim?.subscribe(changed) : watchPath(path, changed);
    if (stop) {
      active.set(key, stop);
    }
  }

  function retain(keys: string[]) {
    const keep = new Set(keys);
    for (const [key, stop] of active) {
      if (keep.has(key)) {
        continue;
      }
      active.delete(key);
      dirty.delete(key);
      stop();
    }
    if (!dirty.size) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (active.size > MAX_SOURCES) {
      throw Error(SOURCE_LIMIT);
    }
  }

  return {
    read(key: string) {
      if (key === "nvim") {
        listen(key);
        return JSON.stringify(host?.nvim?.getSnapshot() ?? null);
      }
      const [kind, name, lines] = JSON.parse(key);
      if (typeof name !== "string") {
        throw Error("expected a file path string");
      }
      const path = resolve(cwd, name);
      if (kind === "log") {
        if (!Number.isInteger(lines) || lines < 1 || lines > 2000) {
          throw Error("useLog expects 1–2000 lines");
        }
        listen(key, path);
        return readLog(path, lines);
      }
      if (kind !== "text" && kind !== "json") {
        throw Error("Unknown data source");
      }
      listen(key, path);
      return readText(path);
    },
    takeChanges() {
      const keys = [...dirty];
      dirty.clear();
      return keys;
    },
    retain,
    dispose: () => retain([]),
  };
}
