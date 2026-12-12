import { execFile } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

export const previewBytes = 128 * 1024;

export function label(value: string): string {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ");
}

export function plainText(value: string): string {
  return stripVTControlCharacters(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Bidi_Control}]/gu, "");
}

interface Options {
  cwd?: string;
  truncate?: boolean;
}

export function run(file: string, args: string[], signal: AbortSignal, options: Options = {}): Promise<string> {
  signal.throwIfAborted();
  const maxBuffer = options.truncate ? previewBytes : 32 * 1024 * 1024;
  const settings = { signal, cwd: options.cwd, timeout: 8000, maxBuffer };
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, settings, (error, stdout, stderr) => {
      if (signal.aborted) return reject(signal.reason);
      if (!error) return resolve(stdout);
      const overflow = error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && error.message.startsWith("stdout");
      if (options.truncate && overflow) {
        return resolve(`${stdout}\n… 预览已截断`);
      }
      const reason = stderr.trim() || (error.killed ? `${file} 超时` : error.message);
      reject(new Error(label(reason.slice(0, 512))));
    });
    child.stdin?.end();
  });
}
