import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { currentPairing } from "../../session/neovim/api.js";
import type { NeovimLocation } from "../../session/neovim/rpc.js";
import type { Params } from "./rpc.js";

interface Snapshot extends NeovimLocation {
  buffer: number;
  version: number;
  first: number;
  last: number;
  start: number;
  preview: string[];
  text: string;
  tooLarge?: boolean;
}
export type Location = (Snapshot & { id: string }) | null;

export class Neovim {
  private timer?: NodeJS.Timeout;
  private generation = 0;
  private pairing?: string;
  private readonly snapshots = new Map<string, NonNullable<Location>>();
  current: Location = null;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly publish: (location: Location) => void,
    private readonly report: (message: string) => void,
  ) {}

  changed() {
    const pairing = currentPairing(this.pi)?.target.pairing_id;
    if (this.pairing !== pairing) {
      this.reset();
      this.pairing = pairing;
      this.publish(null);
    }
    if (!pairing || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, 45);
  }

  private async refresh() {
    const active = currentPairing(this.pi);
    if (!active) return;
    const generation = ++this.generation;
    try {
      const value = await active.editor.call<Snapshot | null>("surface_snapshot");
      if (generation !== this.generation || currentPairing(this.pi) !== active) return;
      this.current = value && { ...value, id: randomUUID() };
      if (this.current) {
        this.snapshots.set(this.current.id, this.current);
        if (this.snapshots.size > 128) this.snapshots.delete(this.snapshots.keys().next().value!);
      }
      this.publish(this.current);
    } catch (error) {
      if (generation !== this.generation) return;
      this.current = null;
      this.publish(null);
      this.report(`Neovim: ${String(error)}`);
    }
  }

  // A window may reconnect with a pinned selection and an unsent comment.
  pause() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.generation++;
    this.current = null;
  }

  reset() {
    this.pause();
    this.pairing = undefined;
    this.snapshots.clear();
  }

  async action(method: string, { id, comment = "" }: Params, editor?: PromptEditorApi) {
    const active = currentPairing(this.pi);
    const item = typeof id === "string" && this.snapshots.get(id);
    if (!item || !active || active.target.pairing_id !== this.pairing) throw new Error("快照已过期，请重新跟随 Neovim");
    if (method === "nvim.open") {
      const { buffer, path, line, version } = item;
      await active.editor.call("surface_open", { buffer, path, line, version });
      return { line };
    }
    if (method !== "pi.attach") throw new Error("未知操作");
    if (!editor) throw new Error("当前会话没有可用的 Pi 草稿");
    if (item.tooLarge) throw new Error("请将选区缩小到 256 行、32 KiB 以内");
    if (typeof comment !== "string" || comment.length > 4096) throw new Error("评论最多 4096 字符");
    const range = `#L${item.first}` + (item.last === item.first ? "" : `–L${item.last}`);
    const source = `${item.path || "[No Name]"}${range} · Neovim v${item.version}${item.modified ? " · 未保存" : ""}`;
    const number = editor.addAnnotation(clean(source).replaceAll("\n", " "), clean(item.text), clean(comment));
    return { number };
  }
}

function clean(value: string) {
  return value.replace(/[^\P{Cc}\n\t]/gu, "�");
}
