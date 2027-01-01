import { Worker } from "node:worker_threads";
import type { ProjectFocus, ProjectWindow } from "@dotfiles/pi-native";

export type Mode = "files" | "grep";
export type ProjectPage = ProjectWindow & { complete: boolean; notice?: string };
export interface ReadRequest {
  type: "read";
  id: number;
  mode: Mode;
  query: string;
  start: number;
  size: number;
  focus?: ProjectFocus;
}
export type Request = ReadRequest | { type: "refresh"; mode: Mode } | { type: "pause" | "close" };
export type Response = { id: number; page: ProjectPage } | { id: number; error: string };

/** One worker per panel. Every new range supersedes the previous subscription. */
export class ProjectEngine {
  private worker?: Worker;
  private id = 0;
  private active?: { id: number; publish(page: ProjectPage): void; fail(error: string): void };

  constructor(private readonly cwd: string) {}

  private start() {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: this.cwd });
    worker.on("message", (response: Response) => {
      const active = this.active;
      if (active?.id !== response.id) {
        return;
      }
      if ("error" in response) {
        active.fail(response.error);
      } else {
        active.publish(response.page);
      }
    });
    const failed = (error: Error) => {
      if (worker !== this.worker) {
        return;
      }
      this.worker = undefined;
      this.active?.fail(error.message);
    };
    worker.once("error", failed);
    worker.once("exit", () => failed(new Error("项目搜索进程已退出")));
    return worker;
  }

  query(
    mode: Mode,
    query: string,
    signal: AbortSignal,
    publish: (page: ProjectPage) => void,
    fail: (error: string) => void,
  ) {
    const active = (this.active = { id: 0, publish, fail });
    signal.addEventListener(
      "abort",
      () => {
        if (this.active !== active) {
          return;
        }
        this.active = undefined;
        this.worker?.postMessage({ type: "pause" } satisfies Request);
      },
      { once: true },
    );
    return (start: number, size: number, focus?: ProjectFocus) => {
      if (signal.aborted) {
        return;
      }
      active.id = ++this.id;
      try {
        this.worker ??= this.start();
        this.worker.postMessage({ type: "read", id: active.id, mode, query, start, size, focus } satisfies Request);
      } catch (error) {
        fail(String(error));
      }
    };
  }

  refresh(mode: Mode) {
    this.worker?.postMessage({ type: "refresh", mode } satisfies Request);
  }

  dispose() {
    this.active = undefined;
    this.worker?.postMessage({ type: "close" } satisfies Request);
    this.worker = undefined;
  }
}
