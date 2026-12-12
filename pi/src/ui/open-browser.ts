import { execFile, type ExecFileException } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";

const run = promisify(execFile);

/** Wait for the selected launcher to accept the URL. Rex owns localhost forwarding. */
export async function openBrowser(url: string): Promise<void> {
  const command: [string, ...string[]] = process.env.REX_BLOCK
    ? ["rex", "open"]
    : [process.platform === "darwin" ? "open" : "xdg-open"];
  const [file, ...args] = command;
  try {
    // Rex treats an existing path as a file even when it looks like a URL. Avoid matching project files.
    await run(file, [...args, url], { cwd: "/" });
  } catch (cause) {
    const { code, signal, message, stderr, stdout } = cause as ExecFileException;
    const reason =
      stderr?.trim() || stdout?.trim() || signal || (typeof code === "number" ? `退出码 ${code}` : message);
    throw new Error(`${command.join(" ")} 失败：${stripVTControlCharacters(reason)}\n${url}`, { cause });
  }
}
