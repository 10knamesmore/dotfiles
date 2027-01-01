import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Duplex } from "node:stream";
import { loadNative, type Input, type NativeTerminal, type Region, type SharedMemory } from "@dotfiles/pi-native";

type Launch = { argv: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number };
type Request = { seq: number } & (
  | ({ op: "launch" } & Launch)
  | { op: "list" }
  | ({ id: string } & (
      | { op: "inspect" }
      | { op: "read"; rect?: Region; cells: boolean; trim: boolean; after?: number; timeout: number }
      | { op: "history"; ansi: boolean }
      | { op: "input"; events: (Omit<Input, "data"> & { data?: string })[] }
      | { op: "resize"; cols: number; rows: number }
      | { op: "signal"; signal: number; target: string }
      | { op: "wait" | "close"; timeout: number }
    ))
);

type Status =
  | { kind: "running" }
  | { kind: "exited"; code: number | null; signal: number | null }
  | { kind: "error"; error: string };

function grid(cols: number, rows: number) {
  if (![cols, rows].every((n) => Number.isInteger(n) && n > 0 && n <= 65535)) {
    throw new Error("Terminal columns and rows must be positive 16-bit integers");
  }
  return { cols, rows };
}

export class Terminal {
  readonly id = randomUUID();
  readonly native: NativeTerminal;
  readonly argv: string[];
  readonly cwd: string;
  size: { cols: number; rows: number };
  status: Status = { kind: "running" };
  lastRead?: number;
  private onOutput?: () => void;
  private onExit?: () => void;

  constructor({ argv, cwd, env, cols, rows }: Launch, notify: () => void) {
    this.argv = argv;
    this.cwd = cwd;
    this.size = grid(cols, rows);
    const { NativeTerminal } = loadNative();
    this.native = new NativeTerminal(
      { shell: argv[0]!, args: argv.slice(1), cwd, env, ...this.size },
      (code, signal, error) => {
        this.status = error ? { kind: "error", error } : { kind: "exited", code, signal };
        this.onExit?.();
        notify();
      },
      () => {
        this.lastRead = undefined;
        this.onOutput?.();
      },
    );
  }

  resize(cols: number, rows: number) {
    const size = grid(cols, rows);
    if (cols !== this.size.cols || rows !== this.size.rows) {
      this.native.resize(cols, rows);
      this.size = size;
    }
    return size;
  }

  inspect() {
    return {
      id: this.id,
      pid: this.native.pid,
      argv: this.argv,
      cwd: this.cwd,
      ...this.size,
      status: this.status,
      closed: this.status.kind !== "running",
    };
  }

  /** The SDK serializes requests on the worker's one duplex stream. */
  wait(timeout: number, signal: AbortSignal, output: boolean): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        this.onExit = this.onOutput = undefined;
        resolve();
      };
      const timer = setTimeout(finish, timeout * 1000);
      this.onExit = finish;
      if (output) {
        this.onOutput = finish;
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

/** The Pi session owns PTYs. Replacing a Python worker only replaces its connection. */
export class HeadlessTerminals {
  private readonly terminals = new Map<string, Terminal>();
  private readonly listeners = new Set<() => void>();

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly notify = () => {
    for (const listener of this.listeners) {
      listener();
    }
  };

  list(): Terminal[] {
    return Array.from(this.terminals.values());
  }

  get(id: string) {
    return this.terminals.get(id);
  }

  launch(command: Launch) {
    const terminal = new Terminal(command, this.notify);
    this.terminals.set(terminal.id, terminal);
    this.notify();
    return terminal;
  }

  release(terminal: Terminal) {
    this.terminals.delete(terminal.id);
    this.notify();
    terminal.native.dispose();
  }

  connect(stream: Duplex): TerminalConnection {
    return new TerminalConnection(stream, this);
  }

  close(): void {
    for (const terminal of this.terminals.values()) {
      terminal.native.dispose();
    }
    this.terminals.clear();
    this.notify();
    this.listeners.clear();
  }
}

export class TerminalConnection {
  private pending?: AbortController;
  private snapshot?: SharedMemory;

  constructor(
    private readonly stream: Duplex,
    private readonly terminals: HeadlessTerminals,
  ) {
    const lines = createInterface({ input: stream });
    lines.on("line", (line) => {
      let request: Request | { op: "attached"; name: string };
      try {
        request = JSON.parse(line);
      } catch {
        // readline emits a partial last frame if the worker dies mid-write.
        this.close();
        return;
      }
      if (request.op === "attached") {
        if (this.snapshot?.name === request.name) {
          this.releaseSnapshot();
        }
        return;
      }
      this.cancel();
      const controller = new AbortController();
      this.pending = controller;
      const reply = (message: object) => {
        if (controller.signal.aborted) {
          return;
        }
        this.pending = undefined;
        stream.write(`${JSON.stringify({ seq: request.seq, ...message })}\n`);
      };
      this.run(request, controller.signal).then(
        (result) => reply({ result }),
        (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }),
      );
    });
    lines.on("error", () => this.close());
    lines.on("close", () => this.cancel());
  }

  private releaseSnapshot(): void {
    this.snapshot?.discard();
    this.snapshot = undefined;
  }

  cancel(): void {
    this.pending?.abort();
    this.pending = undefined;
    this.releaseSnapshot();
  }

  close(): void {
    this.cancel();
    this.stream.destroy();
  }

  private async run(request: Request, signal: AbortSignal): Promise<unknown> {
    if (request.op === "launch") {
      return this.terminals.launch(request).inspect();
    }
    if (request.op === "list") {
      return this.terminals.list().map((terminal) => terminal.inspect());
    }

    const terminal = this.terminals.get(request.id);
    if (!terminal) {
      throw new Error(`Unknown headless terminal: ${request.id}`);
    }
    const { native } = terminal;
    switch (request.op) {
      case "inspect": {
        return terminal.inspect();
      }
      case "read": {
        // A change between the previous snapshot and this request has already
        // invalidated lastRead. In that case return a fresh snapshot immediately.
        if (
          request.after !== undefined &&
          request.after === terminal.lastRead &&
          terminal.status.kind === "running" &&
          request.timeout > 0
        ) {
          await terminal.wait(request.timeout, signal, true);
          signal.throwIfAborted();
        }
        const { cells, ...screen } = native.snapshot(request.trim, request.cells, request.rect ?? undefined);
        terminal.lastRead = request.seq;
        this.snapshot = cells;
        return { ...screen, status: terminal.status, cells: cells?.name };
      }
      case "history": {
        return native.history(request.ansi);
      }
      case "input": {
        return native.input(
          request.events.map(({ data, ...event }) => ({
            ...event,
            data: data === undefined ? undefined : Buffer.from(data, "base64"),
          })),
        );
      }
      case "resize": {
        const size = terminal.resize(request.cols, request.rows);
        return { requested: size, actual: size };
      }
      case "signal": {
        native.signal(request.signal, request.target);
        return null;
      }
      case "close":
      case "wait": {
        if (request.op === "close") {
          native.stop();
        }
        if (terminal.status.kind === "running" && request.timeout > 0) {
          await terminal.wait(request.timeout, signal, false);
          signal.throwIfAborted();
        }
        const closed = terminal.status.kind !== "running";
        if (closed && request.op === "close") {
          this.terminals.release(terminal);
        }
        return { closed, timed_out: !closed, status: terminal.status };
      }
    }
  }
}
