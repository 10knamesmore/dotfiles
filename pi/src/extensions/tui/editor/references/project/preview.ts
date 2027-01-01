import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { Preview, RenderedPreview } from "@dotfiles/pi-ui/picker/types";
import type { PreviewRenderer } from "../../../../session/neovim/renderer.js";

export type FileTarget = { path: string; line?: undefined } | { path: string; line: number; expected: string };

export function location(target: FileTarget) {
  const path = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(target.path) ? JSON.stringify(target.path) : target.path;
  return target.line === undefined ? path : `${path}:${target.line}`;
}

// Read blocks instead of awaiting every skipped line. A generated line can be much
// larger than the whole preview; keep only a bounded prefix even across blocks.
async function read(path: string, target: FileTarget, context: boolean, signal: AbortSignal) {
  const line = target.line ?? 1;
  let first = context ? Math.max(1, line - 100) : line;
  const end = context ? line + 300 : line;
  const limit = 256 * 1024;
  const lines: string[] = [];
  const block = Buffer.allocUnsafe(limit);
  const prefix = Buffer.allocUnsafe(8192);
  let size = 0;
  let number = 1;
  let length = 0;
  const stale = () => new Error(`${location(target)} 内容已变化，请按 Ctrl+R 刷新并重新选择`);
  function finishLine() {
    if (number >= first) {
      const clipped = length > prefix.length;
      const text = clipped
        ? prefix.toString().replace(/\uFFFD$/u, "") + "…"
        : prefix.toString("utf8", 0, length).replace(/\r$/, "");
      if (target.line === number && (clipped || text !== target.expected)) {
        throw stale();
      }
      lines.push(text);
      size += Buffer.byteLength(text);
      while (size > limit && first < line) {
        size -= Buffer.byteLength(lines.shift()!);
        first++;
      }
    }
    length = 0;
    number++;
  }

  signal.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) {
      throw new Error("无法引用非普通文件");
    }
    while (number <= end && (number <= line || size < limit)) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(block, 0, block.length, null);
      if (!bytesRead) {
        if (length) {
          finishLine();
        }
        break;
      }
      const bytes = block.subarray(0, bytesRead);
      if (bytes.includes(0)) {
        throw new Error("二进制文件无法预览");
      }
      let start = 0;
      while (start < bytesRead && number <= end && (number <= line || size < limit)) {
        const newline = bytes.indexOf(10, start);
        const stop = newline < 0 ? bytesRead : newline;
        if (number >= first && length < prefix.length) {
          bytes.copy(prefix, length, start, stop);
        }
        length += stop - start;
        if (newline >= 0) {
          finishLine();
        }
        start = stop + 1;
      }
    }
    if (target.line !== undefined && number <= line) {
      throw stale();
    }
    return { lines, highlight: target.line === undefined ? undefined : line - first + 1 };
  } finally {
    await file.close();
  }
}

export async function previewFile(
  cwd: string,
  target: FileTarget,
  renderer: PreviewRenderer,
  signal: AbortSignal,
): Promise<Preview | RenderedPreview> {
  const path = resolve(cwd, target.path);
  const { lines, highlight } = await read(path, target, true, signal);
  const title = location(target);
  if (!lines.length) {
    return { title, text: "空文件" };
  }
  return renderer.preview({ lines, path, filetype: "", first: highlight, last: highlight }, title, signal);
}

export async function fileInsertion(cwd: string, target: FileTarget, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = resolve(cwd, target.path);
  if (target.line !== undefined) {
    await read(path, target, false, signal);
  } else if (!(await stat(path)).isFile()) {
    throw new Error("无法引用非普通文件");
  }
  signal.throwIfAborted();
  return location(target);
}
