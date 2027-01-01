import { spawn } from "node:child_process";
import { parentPort, workerData } from "node:worker_threads";
import { loadNative } from "@dotfiles/pi-native";
import type { Mode, ReadRequest, Request, Response } from "./engine.ts";

const { ProjectIndex } = loadNative();
const port = parentPort!;
const excluded = [".git", "node_modules", "target", ".venv", "__pycache__", ".DS_Store"];
const commands = {
  files: [
    "fd",
    "-0",
    "--color=never",
    "--type",
    "f",
    "--hidden",
    "--follow",
    ...excluded.flatMap((name) => ["--exclude", name]),
  ],
  // ProjectIndex skips long lines itself. rg -M would emit searchable omission messages.
  grep: [
    "rg",
    "--no-config",
    "--heading",
    "-0",
    "-n",
    "--color=never",
    "--hidden",
    "--encoding=none",
    ...excluded.flatMap((name) => ["-g", `!${name}`]),
    "-e",
    "",
    ".",
  ],
} as const;

const scans = new Map<Mode, ReturnType<typeof scan>>();
let active: ReadRequest | undefined;
let scheduled = false;
let lastPublished = -Infinity;

function send(message: Response) {
  port.postMessage(message);
}

function schedule(mode: Mode) {
  if (active?.mode !== mode || scheduled) {
    return;
  }
  scheduled = true;
  setImmediate(() => {
    scheduled = false;
    const current = active;
    if (!current) {
      return;
    }
    const { id, mode, start, size, focus } = current;
    const scan = scans.get(mode)!;
    try {
      // Return to the event loop between batches so typing or closing can interrupt a scan.
      const caughtUp = scan.index.advance(4096);
      const complete = caughtUp && scan.finished;
      const now = performance.now();
      if (complete || now - lastPublished >= 50) {
        const page = scan.index.page(start, size, focus);
        send({ id, page: { ...page, complete, notice: scan.notice } });
        lastPublished = now;
      }
      if (!caughtUp) {
        schedule(mode);
      }
    } catch (error) {
      fail(mode, error);
    }
  });
}

function drop(mode: Mode) {
  const entry = scans.get(mode);
  if (!entry) {
    return;
  }
  scans.delete(mode);
  entry.close();
}

function fail(mode: Mode, error: unknown) {
  drop(mode);
  if (active?.mode === mode) {
    send({ id: active.id, error: error instanceof Error ? error.message : String(error) });
    active = undefined;
  }
}

function scan(mode: Mode) {
  const index = new ProjectIndex(mode === "grep");
  const [program, ...args] = commands[mode];
  const child = spawn(program, args, { cwd: workerData, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let closed = false;
  const entry = {
    index,
    finished: false,
    notice: "",
    close() {
      closed = true;
      if (!entry.finished) {
        child.kill();
      }
      index.clear();
    },
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data: string) => {
    if (stderr.length < 2048) {
      stderr += data.slice(0, 2048 - stderr.length);
    }
  });
  const failed = (error: Error) => {
    if (!closed) {
      fail(mode, error);
    }
  };
  child.on("error", failed);
  child.stdout.on("error", failed);
  child.stderr.on("error", failed);
  child.stdout.on("data", (data: Buffer) => {
    if (closed) {
      return;
    }
    try {
      index.append(data);
      schedule(mode);
    } catch (error) {
      fail(mode, error);
    }
  });
  child.once("close", (code) => {
    if (closed) {
      return;
    }
    entry.finished = true;
    try {
      index.finish();
      if (code !== 0 && !(mode === "grep" && code === 1)) {
        const message = stderr.trim() || `${program} 退出码 ${code}`;
        if (!index.page(0, 1).count) {
          throw new Error(message);
        }
        entry.notice = `  部分文件读取失败：${message}`;
      }
      schedule(mode);
    } catch (error) {
      fail(mode, error);
    }
  });
  return entry;
}

port.on("message", (request: Request) => {
  if (request.type === "read") {
    active = request;
    // Avoid flashing a provisional winner when a warm query fits in one frame.
    lastPublished = performance.now() - 34;
    const { mode, query } = request;
    try {
      if (!scans.has(mode)) {
        scans.set(mode, scan(mode));
      }
      scans.get(mode)!.index.query(query);
      schedule(mode);
    } catch (error) {
      fail(mode, error);
    }
  } else if (request.type === "refresh") {
    if (active?.mode === request.mode) {
      active = undefined;
    }
    drop(request.mode);
  } else {
    active = undefined;
    if (request.type === "close") {
      for (const mode of scans.keys()) {
        drop(mode);
      }
      port.close();
    }
  }
});
