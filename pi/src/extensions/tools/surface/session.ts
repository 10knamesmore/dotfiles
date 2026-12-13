import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, watch, type FSWatcher } from "node:fs";
import { mkdir, open, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { Neovim } from "./neovim.js";
import { listen, type Notify, type Peer } from "./rpc.js";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
export type Manifest = { title: string; neovim: boolean };

export async function readSource(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error("App.tsx 需要是 1 MiB 以内的普通文件");
    const source = await file.readFile("utf8");
    if (!source.trim()) throw new Error("App.tsx 为空");
    return { source, revision: Math.trunc(info.mtimeMs * 1000) };
  } finally {
    await file.close();
  }
}

class Surface {
  readonly clients = new Set<Notify>();
  readonly requests = new Map<string, Promise<unknown>>();
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private generation = 0;
  code?: Awaited<ReturnType<typeof readSource>>;
  status = "等待打开";
  readonly path: string;

  constructor(
    readonly id: string,
    readonly dir: string,
    readonly manifest: Manifest,
  ) {
    this.path = join(dir, "App.tsx");
  }

  watch(update: () => void, warn: (msg: string) => void) {
    if (this.watcher) return;
    this.watcher = watch(this.dir, { persistent: false }, (_, name) => {
      if (name && name !== "App.tsx") return;
      clearTimeout(this.timer);
      this.timer = setTimeout(
        () =>
          void this.refresh()
            .then((changed) => {
              if (changed) update();
            })
            .catch((error) => warn(String(error))),
        100,
      );
    });
    this.watcher.on("error", (error) => warn(error.message));
  }

  async refresh() {
    const generation = ++this.generation;
    const next = await readSource(this.path);
    if (generation !== this.generation || this.code?.source === next.source) return false;
    if (this.code) next.revision = Math.max(this.code.revision + 1, next.revision);
    this.code = next;
    this.status = "等待加载";
    return true;
  }

  stop() {
    this.generation++;
    clearTimeout(this.timer);
    this.watcher?.close();
    this.watcher = undefined;
    this.code = undefined;
    this.status = "窗口已断开";
  }
}

export class Session {
  private readonly apps = new Map<string, Surface>();
  private readonly nvim: Neovim;
  private listening?: Promise<() => void>;
  private closed = false;
  private readonly dir: string;

  constructor(
    pi: ExtensionAPI,
    root: string,
    readonly id: string,
    private readonly editor: () => PromptEditorApi | undefined,
    private readonly warn: (msg: string) => void,
  ) {
    this.dir = join(root, id);
    this.nvim = new Neovim(
      pi,
      (location) => {
        for (const app of this.apps.values()) {
          if (app.manifest.neovim) for (const notify of app.clients) notify("nvim.location", location);
        }
      },
      warn,
    );
  }

  async resume() {
    if (!uuid.test(this.id)) return;
    const entries = await readdir(this.dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const { name: id } of entries.filter((entry) => entry.isDirectory() && uuid.test(entry.name))) {
      const dir = join(this.dir, id);
      try {
        const data = JSON.parse(await readFile(join(dir, "surface.json"), "utf8"));
        if (typeof data.title !== "string" || typeof data.neovim !== "boolean") throw new Error("无效的 surface.json");
        this.apps.set(id, new Surface(id, dir, data));
      } catch (error) {
        this.warn(`${id}: ${String(error)}`);
      }
    }
    if (this.apps.size) await this.start();
  }

  private async start() {
    if (!uuid.test(this.id)) throw new Error("Surface 需要 UUID 格式的 Pi 会话 ID");
    if (this.closed) throw new Error("Pi 会话已关闭");
    this.listening ??= listen(this.id, (notify) => this.connect(notify)).catch((error) => {
      this.listening = undefined;
      throw error;
    });
    await this.listening;
  }

  async create(source: string, manifest: Manifest) {
    await this.start();
    const id = randomUUID();
    const app = new Surface(id, join(this.dir, id), manifest);
    await mkdir(app.dir, { mode: 0o700, recursive: true });
    await writeFile(app.path, source, { flag: "wx", mode: 0o600 });
    await writeFile(join(app.dir, "surface.json"), JSON.stringify(manifest, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    this.apps.set(id, app);
    return id;
  }

  async link(id: string) {
    const app = this.apps.get(id);
    if (!app) throw new Error("当前 Pi 会话没有这个 Surface");
    await this.start();
    const { stdout } = await promisify(execFile)("tlink", ["surface", "--session", this.id, "--id", id, "--url-only"], {
      timeout: 10000,
    });
    return { id, ...app.manifest, path: app.path, url: stdout.trim() };
  }

  inspect() {
    return Array.from(this.apps.values(), (app) => ({
      id: app.id,
      ...app.manifest,
      path: app.path,
      status: app.status,
      windows: app.clients.size,
      revision: app.code?.revision,
    }));
  }

  private subscribed() {
    return [...this.apps.values()].some((app) => app.manifest.neovim && app.clients.size);
  }

  locationChanged() {
    if (this.subscribed()) this.nvim.changed();
  }

  private snapshot(app: Surface) {
    return { ...app.code, title: app.manifest.title, location: app.manifest.neovim ? this.nvim.current : null };
  }

  private connect(notify: Notify): Peer {
    let bound: Surface | undefined;
    return {
      request: async (method, params) => {
        if (this.closed) throw new Error("Pi 会话已关闭");
        if (method === "session.hello") {
          const app = typeof params.surface === "string" && this.apps.get(params.surface);
          if (bound || !app || params.session !== this.id) throw new Error("Surface 与会话不匹配");
          app.watch(() => {
            for (const send of app.clients) send("surface.update", this.snapshot(app));
          }, this.warn);
          try {
            if (!app.code) await app.refresh();
            if (!app.code || this.closed) throw new Error("Surface 暂不可用");
          } catch (error) {
            if (!app.clients.size) app.stop();
            throw error;
          }
          if (app.manifest.neovim && !this.subscribed()) this.nvim.changed();
          bound = app;
          app.clients.add(notify);
          return this.snapshot(app);
        }
        if (!bound?.manifest.neovim) throw new Error("此 Surface 没有 Neovim 权限");
        const { requestId } = params;
        if (typeof requestId !== "string" || !uuid.test(requestId)) throw new Error("缺少请求 ID");
        const { requests } = bound;
        const prior = requests.get(requestId);
        if (prior) return prior;
        const result = this.nvim.action(method, params, this.editor());
        requests.set(requestId, result);
        if (requests.size > 256) requests.delete(requests.keys().next().value!);
        return result;
      },
      notification: (method, params) => {
        if (!bound || params.revision !== bound.code?.revision) return;
        if (method === "surface.ready") bound.status = "已加载";
        if (method === "surface.error" && typeof params.message === "string") {
          bound.status = params.message.replace(/\p{Cc}/gu, " ").slice(0, 1000);
          this.warn(`${bound.manifest.title}: ${bound.status}`);
        }
      },
      close: () => {
        if (!bound) return;
        bound.clients.delete(notify);
        if (!bound.clients.size) bound.stop();
        if (!this.subscribed()) this.nvim.pause();
      },
    };
  }

  async close() {
    this.closed = true;
    this.nvim.reset();
    for (const app of this.apps.values()) app.stop();
    const stop = await this.listening;
    stop?.();
  }
}
