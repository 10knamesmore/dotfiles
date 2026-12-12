import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { fileLinker } from "./protocol.ts";
import { listen, type Receiver } from "./receiver.ts";

export type { Receiver } from "./receiver.ts";

export interface Callbacks {
  readonly closed: boolean;
  /** Each activation invokes fn until dispose() or close(). */
  register(fn: () => void): { url: string; dispose(): void };
  /** Waits for the listener to exit. Already running callbacks may finish later. */
  close(): Promise<void>;
}

export interface Links {
  /** Relative cwd starts at the createLinks directory; path starts at cwd. Lines are one-based. */
  file(path: string, options?: { cwd?: string; line?: number }): string;
  /** Starts a dedicated listener and waits for its ready message. */
  listen(): Promise<Receiver>;
  /** Owns a dedicated listener. Callback and listener errors default to process warnings. */
  callbacks(options?: { onError?: (error: Error) => void }): Promise<Callbacks>;
}

/** Capture the working directory and run `tlink context` once. File links need no further I/O. */
export async function createLinks({
  binary = "tlink",
  cwd = ".",
}: { binary?: string; cwd?: string } = {}): Promise<Links> {
  const directory = resolve(cwd);
  const { stdout } = await promisify(execFile)(binary, ["context"], {
    cwd: directory,
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  const open = () => listen(binary, directory);
  return {
    file: fileLinker(stdout, directory),
    listen: open,
    async callbacks({ onError = (error: Error) => process.emitWarning(error) } = {}) {
      return dispatch(await open(), onError);
    },
  };
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function dispatch(receiver: Receiver, onError: (error: Error) => void): Callbacks {
  const handlers = new Map<string, () => void>();

  async function report(error: unknown) {
    try {
      await onError(asError(error));
    } catch (cause) {
      process.emitWarning(asError(cause));
    }
  }

  async function invoke(fn: () => void) {
    try {
      await fn();
    } catch (error) {
      await report(error);
    }
  }

  async function consume() {
    try {
      for await (const { token } of receiver.events) {
        const fn = handlers.get(token);
        if (fn) void invoke(fn);
      }
    } catch (error) {
      void report(error);
    } finally {
      handlers.clear();
    }
  }

  const consuming = consume();
  return {
    get closed() {
      return receiver.closed;
    },
    register(fn) {
      const token = randomBytes(16).toString("hex");
      const url = receiver.link(token);
      handlers.set(token, fn);
      return {
        url,
        dispose() {
          handlers.delete(token);
        },
      };
    },
    async close() {
      handlers.clear();
      await Promise.all([receiver.close(), consuming]);
    },
  };
}
