import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import { formatFooterCwd } from "@dotfiles/pi-ui/status-format";
import { tint } from "./highlight.js";
import { label } from "./process.js";
import type { Candidate, Provider, Preview } from "./types.js";

const script = fileURLToPath(new URL("./rex.lua", import.meta.url));

interface Pane {
  id: string;
  index: number;
  tab: string;
  pane: string;
  host: string;
  hostLabel?: string;
  program?: string;
  pid?: number;
  cwd?: string;
  home?: string;
  exit?: number;
  screen?: string;
}

interface Layout {
  source: { tab: number; host: string };
  panes: Pane[];
}

function connect(source: string) {
  const child = spawn("rex", ["do", "--autostart=false", "-s", source, "-b", source, script]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let failure = "Rex 连接已关闭";
  child.stderr.on("data", (data) => (failure = label(data.toString().slice(0, 512))));
  child.on("error", (error) => (failure = error.message));
  child.stdin.on("error", () => child.kill("SIGKILL"));
  return {
    close() {
      // io.lines() waits for EOF and can outlive SIGTERM while blocked on stdin.
      child.stdin.end();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const timer = setTimeout(() => child.kill("SIGKILL"), 1000);
      child.once("close", () => clearTimeout(timer));
    },
    async read(target?: string) {
      const timer = setTimeout(() => {
        failure = "Rex 超时";
        child.kill("SIGKILL");
      }, 8000);
      try {
        child.stdin.write(JSON.stringify({ target }) + "\n");
        const line = await lines.next();
        if (line.done) throw new Error(failure);
        return JSON.parse(line.value);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

class Rex {
  private connection?: ReturnType<typeof connect>;
  private pending = Promise.resolve();
  private idle?: NodeJS.Timeout;

  constructor(private readonly source: string) {}

  // The Lua script sends one response per line. Consume it even if the selection changed during the read.
  query<T>(signal: AbortSignal, target?: string): Promise<T> {
    const response = this.pending.then(async () => {
      signal.throwIfAborted();
      clearTimeout(this.idle);
      const connection = (this.connection ??= connect(this.source));
      const result = await connection.read(target).catch((error) => {
        this.close();
        throw error;
      });
      if (this.connection === connection) this.idle = setTimeout(() => this.close(), 4000);
      if (result.error) throw new Error(result.error);
      return result as T;
    });
    this.pending = response.then(
      () => {},
      () => {},
    );
    return response;
  }

  close() {
    clearTimeout(this.idle);
    this.connection?.close();
    this.connection = undefined;
  }
}

function candidate(rex: Rex, localHost: string, pane: Pane): Candidate {
  const tab = label(pane.tab);
  const name = label(pane.pane);
  const host = label(pane.hostLabel ?? (pane.host === localHost ? hostname() : pane.host));
  const status = pane.exit !== undefined ? `exit ${pane.exit}` : pane.pid ? "running" : "";
  const program = label(pane.program ?? status);
  const cwd = label(pane.cwd ?? "");
  const directory = formatFooterCwd(cwd, pane.home);
  const screen = pane.screen ?? "";
  return {
    provider: "rex",
    type: "pane",
    id: pane.id,
    name,
    detail: [tab, program, directory].filter(Boolean).join(" · "),
    columns: [tab, program, directory, screen, host],
    status,
    fields: [cwd, pane.host, String(pane.pid ?? ""), pane.id].filter(Boolean),
    async preview(signal): Promise<Preview> {
      const { text, bottom } = await rex.query<Preview>(signal, pane.id);
      return {
        text,
        format: "vt",
        bottom,
        title: [tab, name, program, directory, host].filter(Boolean).join(" · "),
      };
    },
    insert: () => `Rex ${tab} / ${name}（${pane.id}）`,
  };
}

export function rexProvider(block: string): Provider {
  const rex = new Rex(block);
  return {
    source: "rex",
    dispose: () => rex.close(),
    types: ["pane"],
    headers: ["Tab", "前台程序", "cwd", "屏幕", "主机"],
    highlight: { source: tint(colors.sky), columns: [undefined, { fg: colors.sky }] },
    async load(signal) {
      const { source, panes } = await rex.query<Layout>(signal);
      // Rex encodes an empty Lua table as {}.
      return Object.values(panes)
        .sort((a, b) => Number(b.index === source.tab) - Number(a.index === source.tab))
        .map((pane) => candidate(rex, source.host, pane));
    },
  };
}
