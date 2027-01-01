import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import { formatFooterCwd } from "@dotfiles/pi-ui/status-format";
import { tint } from "@dotfiles/pi-ui/picker/highlight";
import { label } from "@dotfiles/pi-ui/picker/process";
import type { Candidate, Provider, Preview } from "./types.ts";

const script = fileURLToPath(new URL("./rex.lua", import.meta.url));

interface Target {
  session_id: string;
  block_id: string;
}

interface Details {
  program?: string;
  pid?: number;
  cwd?: string;
  home?: string;
  exit?: number;
  screen?: string;
}

interface Pane {
  target: Target;
  session: string;
  index: number;
  tab: string;
  pane?: string;
  host: string;
  hostLabel?: string;
  details?: Details;
}

interface Layout {
  host: string;
  source?: { session: string; tab: number };
  servers?: string[];
  panes: Pane[];
}

type Request = { method: "layout"; target?: string } | { method: "preview" | "details"; target: Target };

function connect(server?: string) {
  const args = server ? ["-S", server] : [];
  const child = spawn("rex", [...args, "--autostart=false", "do", "--all", script]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let failure = "Rex 连接已关闭";
  child.stderr.on("data", (data) => (failure = label(data.toString().slice(0, 512))));
  child.on("error", (error) => (failure = error.message));
  child.stdin.on("error", () => child.kill("SIGKILL"));
  return {
    close() {
      // io.lines() waits for EOF and can outlive SIGTERM while blocked on stdin.
      child.stdin.end();
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      const timer = setTimeout(() => child.kill("SIGKILL"), 1000);
      child.once("close", () => clearTimeout(timer));
    },
    async read(request: Request) {
      const timer = setTimeout(() => {
        failure = "Rex 超时";
        child.kill("SIGKILL");
      }, 8000);
      try {
        child.stdin.write(JSON.stringify(request) + "\n");
        const line = await lines.next();
        if (line.done) {
          throw new Error(failure);
        }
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

  constructor(readonly server?: string) {}

  // The Lua script sends one response per line. Consume it even if the selection changed during the read.
  query<T>(signal: AbortSignal, request: Request): Promise<T> {
    const response = this.pending.then(async () => {
      signal.throwIfAborted();
      clearTimeout(this.idle);
      const connection = (this.connection ??= connect(this.server));
      const result = await connection.read(request).catch((error) => {
        this.close();
        throw error;
      });
      if (this.connection === connection) {
        this.idle = setTimeout(() => this.close(), 10_000);
      }
      if (result.error) {
        throw new Error(result.error);
      }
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

function candidate(rex: Rex, serverId: string, pane: Pane): Candidate {
  const { target, details = {} } = pane;
  const server = label(rex.server ?? "local");
  const host = pane.host === serverId ? server : `${server} → ${label(pane.hostLabel ?? pane.host)}`;
  const session = label(pane.session);
  const tab = label(pane.tab);
  const name = label(pane.pane || details.program || target.block_id);
  let status = "";
  if (details.exit !== undefined) {
    status = `exit ${details.exit}`;
  } else if (details.pid) {
    status = "running";
  }
  const program = label(details.program ?? status);
  const cwd = label(details.cwd ?? "");
  const directory = formatFooterCwd(cwd, details.home);
  return {
    provider: "rex",
    type: "pane",
    id: `${serverId}:${target.block_id}`,
    name,
    detail: [rex.server && server, session, tab, program, directory].filter(Boolean).join(" · "),
    columns: [host, session, program, tab, directory, details.screen ?? ""],
    status,
    fields: [cwd, pane.host, String(details.pid ?? ""), target.session_id, target.block_id].filter(Boolean),
    async preview(signal): Promise<Preview> {
      const { text, rows } = await rex.query<{ text: string; rows?: number }>(signal, { method: "preview", target });
      return {
        text: rows ? text.split("\n").slice(-rows).join("\n") : text,
        format: "vt",
        bottom: rows !== undefined,
        title: [host, session, tab, name, program, directory].filter(Boolean).join(" · "),
      };
    },
    insert: () =>
      `Rex ${rex.server ? server : "本机"} / ${session} / ${tab} / ${name}（${target.session_id}，${target.block_id}）`,
  };
}

class Remote extends Rex {
  items: Candidate[] = [];
  private details = new Map<string, Details>();
  private detailsAt = 0;
  private retryAt = 0;

  get unavailable() {
    return this.retryAt !== 0;
  }

  async refresh(signal: AbortSignal, localHost: string, publish: () => void) {
    if (Date.now() < this.retryAt) {
      return;
    }
    let layout: Layout | undefined;
    try {
      layout = await this.query<Layout>(signal, { method: "layout" });
      signal.throwIfAborted();
      this.retryAt = 0;
      const { host, panes } = layout;
      // Rex encodes an empty Lua table as {}.
      const rows = host === localHost ? [] : Object.values(panes);
      const update = () => {
        this.items = rows.map((pane) => candidate(this, host, pane));
        publish();
      };
      for (const pane of rows) {
        pane.details = this.details.get(pane.target.block_id);
      }
      update();

      // Queue one pane at a time so a preview needn't wait for every remote round trip.
      const refreshAll = Date.now() >= this.detailsAt;
      const next = new Map<string, Details>();
      let changed = false;
      for (const pane of rows) {
        if (refreshAll || !pane.details) {
          pane.details = await this.query<Details>(signal, { method: "details", target: pane.target });
          signal.throwIfAborted();
          changed = true;
        }
        next.set(pane.target.block_id, pane.details);
      }
      this.details = next;
      if (refreshAll) {
        this.detailsAt = Date.now() + 10_000;
      }
      if (changed) {
        update();
      }
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      if (!layout) {
        this.items = [];
      }
      this.retryAt = Date.now() + 5000;
      this.close();
      publish();
    }
  }
}

export function rexProvider(block: string): Provider {
  const local = new Rex();
  const remotes = new Map<string, Remote>();
  return {
    source: "rex",
    dispose() {
      local.close();
      for (const remote of remotes.values()) {
        remote.close();
      }
    },
    types: ["pane"],
    headers: ["主机", "Session", "前台程序", "Tab", "cwd", "屏幕"],
    highlight: { source: tint(colors.sky), columns: [undefined, undefined, { fg: colors.sky }] },
    get notice() {
      const failed = [...remotes].filter(([, remote]) => remote.unavailable).map(([name]) => label(name));
      return failed.length ? `  读取失败，稍后重试：${failed.join("、")}` : undefined;
    },
    async load(signal, _live, publish) {
      const { host, source, panes, servers } = await local.query<Layout>(signal, { method: "layout", target: block });
      signal.throwIfAborted();
      if (!source) {
        throw new Error("找不到当前 Pi 窗格");
      }
      const rank = (pane: Pane) => {
        if (pane.target.session_id !== source.session) {
          return 2;
        }
        if (pane.index === source.tab) {
          return 0;
        }
        return 1;
      };
      const items = Object.values(panes)
        .sort((a, b) => rank(a) - rank(b))
        .map((pane) => candidate(local, host, pane));
      const labels = Object.values(servers ?? {});
      for (const [name, remote] of remotes) {
        if (labels.includes(name)) {
          continue;
        }
        remote.close();
        remotes.delete(name);
      }
      const hosts = labels.map((name) => {
        if (!remotes.has(name)) {
          remotes.set(name, new Remote(name));
        }
        return remotes.get(name)!;
      });
      const snapshot = () => items.concat(hosts.flatMap((remote) => remote.items));
      const update = () => publish?.(snapshot());
      if (hosts.length) {
        update();
      }
      await Promise.all(hosts.map((remote) => remote.refresh(signal, host, update)));
      return snapshot();
    },
  };
}
