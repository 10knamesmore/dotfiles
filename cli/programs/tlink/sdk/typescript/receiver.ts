import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { eventToken, parseEvent, readyTemplate } from "./protocol.ts";

export interface Receiver {
  readonly closed: boolean;
  /** Tokens are 1–256 ASCII letters, digits or `_.~-`, excluding `.` and `..`. */
  link(token: string): string;
  /** Single consumer. Breaking out of iteration also closes the listener. */
  readonly events: AsyncIterable<{ token: string }>;
  /** Waits for the process to exit. Listener failures reject both iteration and close. */
  close(): Promise<void>;
}

export async function listen(binary: string, cwd: string): Promise<Receiver> {
  const child = spawn(binary, ["listen"], { cwd });
  await once(child, "spawn");

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  // Keep one iterator across the handshake: ready and the first event can share a read.
  const output = lines[Symbol.asyncIterator]();
  let stderr = "";
  let shutdown: "close" | "eof" | Error | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  const startup = setTimeout(() => stop(new Error("Timed out waiting for tlink listen to be ready")), 30_000);

  function stop(reason: "close" | "eof" | Error) {
    if (shutdown) return;
    shutdown = reason;
    clearTimeout(startup);
    killTimer = setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
    // Rust watches stdin for EOF, including when the parent process dies.
    child.stdin.end();
    lines.close();
    child.stdout.resume();
  }

  child.on("error", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  child.stderr.on("error", stop);
  lines.on("error", stop);
  lines.on("close", () => stop("eof"));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-8192);
  });

  // Retain failures even if the listener dies before the caller starts iterating.
  const exited = new Promise<Error | undefined>((resolve) => {
    child.once("close", (code, signal) => {
      stop("eof");
      clearTimeout(killTimer);
      if (shutdown instanceof Error) return resolve(shutdown);
      if (shutdown === "close" && code === 0) return resolve(undefined);
      const status = signal ? `signal ${signal}` : `exit code ${code}`;
      resolve(new Error(`tlink listen stopped unexpectedly (${status})${stderr.trim() ? `: ${stderr.trim()}` : ""}`));
    });
  });

  async function close() {
    stop("close");
    const error = await exited;
    if (error) throw error;
  }

  let template: string;
  try {
    const first = await output.next();
    if (first.done) throw new Error("tlink listen exited before ready");
    template = readyTemplate(first.value);
    clearTimeout(startup);
  } catch (error) {
    await close();
    throw error;
  }

  async function* events() {
    try {
      while (shutdown !== "close") {
        const next = await output.next();
        if (next.done) break;
        yield parseEvent(next.value);
      }
    } catch (error) {
      if (error instanceof Error) stop(error);
      throw error;
    } finally {
      await close();
    }
  }

  return {
    get closed() {
      return shutdown !== undefined;
    },
    link(token) {
      if (shutdown) throw new Error("tlink listener is closed");
      return template.replace("{token}", eventToken(token));
    },
    events: events(),
    close,
  };
}
