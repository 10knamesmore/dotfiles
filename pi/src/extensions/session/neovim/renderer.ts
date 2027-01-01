import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { decodeMultiStream, encode } from "@msgpack/msgpack";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import type { PreviewFrame, RenderedPreview } from "@dotfiles/pi-ui/picker/types";
import { Grid } from "./grid.ts";

interface Document {
  path: string;
  filetype: string;
  lines: string[];
  first?: number;
  last?: number;
}

interface Layout {
  height: number;
  first: number;
  last: number;
}

interface Request {
  document: Document;
  width: number;
  height: number;
  publish: (frame: PreviewFrame) => void;
}

class EmbeddedNeovim {
  private readonly grid = new Grid();
  private shown?: Document;
  private readonly child;
  private readonly exit;
  private sequence = 0;
  private pending?: (error: Error | undefined, result?: unknown) => void;
  private failure?: Error;

  constructor(private readonly onFrame: () => void) {
    const env = { ...process.env };
    delete env.NVIM;
    delete env.NVIM_LISTEN_ADDRESS;
    delete env.REX_BLOCK;
    delete env.PI_ORIGIN_BLOCK;
    this.child = spawn("nvim", ["--embed", "-u", "NONE", "-i", "NONE", "-n", "--noplugin"], {
      cwd: homedir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.exit = new Promise<void>((resolve) => this.child.once("close", () => resolve()));
    this.child.on("error", (error) => this.fail(error));
    this.child.stdin.on("error", (error) => this.fail(error));
    void this.receive();
  }

  private fail(error: Error) {
    if (this.failure) {
      return;
    }
    this.failure = error;
    this.pending?.(error);
    this.onFrame();
  }

  private async receive() {
    try {
      for await (const frame of decodeMultiStream(this.child.stdout)) {
        const [kind, id, data, result] = frame as [number, string | number, unknown, unknown];
        if (kind === 2 && id === "redraw") {
          this.grid.redraw(data as Parameters<Grid["redraw"]>[0], this.onFrame);
        } else if (kind === 1 && id === this.sequence) {
          this.pending?.(data ? new Error(String((data as [number, string])[1])) : undefined, result);
        }
      }
      this.fail(new Error("Neovim 预览进程已退出"));
    } catch (error) {
      this.fail(error as Error);
    }
  }

  // The render loop awaits each command before issuing the next one.
  private request<T = void>(method: string, ...args: unknown[]): Promise<T> {
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const frame = encode([0, ++this.sequence, method, args]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error("Neovim 预览超时")), 3000);
      this.pending = (error, value) => {
        clearTimeout(timer);
        this.pending = undefined;
        if (error) {
          reject(error);
        } else {
          resolve(value as T);
        }
      };
      this.child.stdin.write(frame);
    });
  }

  private async resize(width: number, height: number) {
    if (width * height > 500_000) {
      throw new Error("预览超过 50 万个屏幕单元格");
    }
    if (!this.grid.width) {
      await this.request("nvim_ui_attach", width, height, { rgb: true, ext_linegrid: true, ext_termcolors: true });
      await this.request("nvim_exec_lua", `require("pi_preview").setup()`, []);
    } else {
      await this.request("nvim_ui_try_resize", width, height);
    }
  }

  async show({ document, width, height }: Request) {
    const changed = this.shown !== document;
    const rows = Math.max(3 * height, document.lines.length + 2, 12);
    if (this.grid.width !== width || (changed && this.grid.height < rows)) {
      await this.resize(width, rows);
      if (!changed) {
        await this.request("nvim_exec_lua", `require("pi_preview").resize()`, []);
      }
    }
    if (changed) {
      await this.request("nvim_exec_lua", `require("pi_preview").show(...)`, [
        document.lines,
        document.filetype,
        document.path,
        document.first ?? 1,
        document.last ?? document.first ?? 1,
      ]);
      this.shown = document;
    }
  }

  async frame(): Promise<PreviewFrame | undefined> {
    // Mermaid and other plugins can add virtual lines after the first flush.
    const layout = await this.request<Layout>("nvim_exec_lua", `return require("pi_preview").measure()`, []);
    if (layout.height > this.grid.height) {
      await this.resize(this.grid.width, layout.height);
      await this.request("nvim_exec_lua", `require("pi_preview").resize()`, []);
      if (this.grid.height < layout.height) {
        throw new Error("Neovim 无法显示完整的预览范围");
      }
      return;
    }
    const lines = this.grid.lines(0, layout.height);
    return this.shown?.first ? { lines, first: layout.first, last: layout.last } : { lines };
  }

  async close() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 1000);
    await this.exit;
    clearTimeout(timer);
  }
}

/** One lazy renderer per Pi session. A new highlight or width supersedes any in-flight layout. */
export class PreviewRenderer {
  private client?: EmbeddedNeovim;
  private current?: Request;
  private last?: { document: Document; signal: AbortSignal; preview: RenderedPreview };
  private running = false;
  private dirty = false;
  private closed = false;

  preview(document: Document, title: string, signal: AbortSignal): RenderedPreview {
    signal.throwIfAborted();
    if (this.last?.signal === signal) {
      if (this.last.preview.title === title && isDeepStrictEqual(this.last.document, document)) {
        return this.last.preview;
      }
    } else {
      signal.addEventListener(
        "abort",
        () => {
          if (this.last?.signal !== signal) {
            return;
          }
          this.last = undefined;
          this.current = undefined;
        },
        { once: true },
      );
    }
    const preview: RenderedPreview = {
      title,
      draw: (width, height, publish) => {
        if (signal.aborted || this.closed) {
          return;
        }
        this.current = { document, width: Math.max(12, width), height, publish };
        this.refresh();
      },
    };
    this.last = { document, signal, preview };
    return preview;
  }

  private refresh() {
    if (!this.current || this.closed) {
      return;
    }
    this.dirty = true;
    if (!this.running) {
      void this.render();
    }
  }

  private async render() {
    this.running = true;
    while (this.dirty && this.current && !this.closed) {
      this.dirty = false;
      const request = this.current;
      try {
        const client = (this.client ??= new EmbeddedNeovim(() => this.refresh()));
        await client.show(request);
        if (this.current !== request) {
          continue;
        }
        this.dirty = false;
        const frame = await client.frame();
        if (!frame) {
          this.dirty = true;
        } else if (this.current === request) {
          request.publish(frame);
        }
      } catch (error) {
        if (this.current === request) {
          this.current = undefined;
          request.publish({ lines: [sanitizeFooterText(String(error))] });
        }
        const failed = this.client;
        this.client = undefined;
        await failed?.close();
      }
    }
    this.running = false;
  }

  async close() {
    this.closed = true;
    this.current = undefined;
    this.last = undefined;
    await this.client?.close();
  }
}
