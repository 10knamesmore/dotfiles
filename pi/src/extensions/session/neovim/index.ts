import { watch, type FSWatcher } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, isAbsolute, relative } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { NEOVIM_INSERT, NEOVIM_LOCATION_CHANGED, type NeovimIndicator } from "@dotfiles/pi-ui/prompt-editor";
import { rexBlock } from "@dotfiles/pi-ui/rex";
import { REQUEST_NEOVIM_PAIRING, type Pairing } from "./api.js";
import { directory, discover, watchLayout, type Candidate } from "./discovery.js";
import { chooseInstance } from "./picker.js";
import { formatReference } from "./references.js";
import type { Editor, NeovimLocation } from "./rpc.js";

async function release(editor: Editor) {
  try {
    await editor.call("unpair");
  } catch {
    // Neovim also clears the pairing when the UI socket closes.
  } finally {
    editor.close();
  }
}

function metadata(pi: ExtensionAPI, ctx: ExtensionContext) {
  const model = ctx.model;
  return {
    name: pi.getSessionName() || basename(ctx.cwd) || "Pi",
    model: model ? { provider: model.provider, id: model.id, name: model.name } : null,
  };
}

function indicator(cwd: string, { path, line, modified, selection }: NeovimLocation): NeovimIndicator {
  const file = isAbsolute(path) ? relative(cwd, path) || "." : path || "[No Name]";
  if (!selection) {
    return { file, modified, position: String(line) };
  }

  const first = Math.min(selection.anchor, line);
  const last = Math.max(selection.anchor, line);
  const lines = first === last ? String(first) : `${first}–${last}`;
  if (selection.kind === "line") {
    return { file, modified, mode: "V", position: lines };
  }

  const { start_col: a, end_col: b } = selection;
  const columns = a === b ? String(a) : `${Math.min(a, b)}–${Math.max(a, b)}`;
  if (selection.kind === "block") {
    return { file, modified, mode: "^V", position: `${lines}:${columns}` };
  }
  const [start, end] = selection.anchor <= line ? [a, b] : [b, a];
  const position = first === last ? `${first}:${columns}` : `${first}:${start}–${last}:${end}`;
  return { file, modified, mode: "v", position };
}

function session(pi: ExtensionAPI, ctx: ExtensionContext) {
  const block = rexBlock(ctx);
  const sessionId = ctx.sessionManager.getSessionId();
  let active: Pairing | undefined;
  let watcher: FSWatcher | undefined;
  let stopLayout: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  let queue = Promise.resolve();

  async function pair(candidate: Candidate, automatic: boolean) {
    const { editor } = candidate;
    if (closed || editor.instance.instance_id === active?.editor.instance.instance_id) {
      return;
    }
    if (candidate.session_id) {
      throw new Error("该 Neovim 已与其他 Pi 配对");
    }
    const location = await editor.call<NeovimLocation>(
      "pair",
      {
        session_id: sessionId,
        cwd: ctx.cwd,
        pid: process.pid,
        rex_block: block ?? null,
        ...metadata(pi, ctx),
      },
      automatic,
    );
    if (closed || editor.closed) {
      throw new Error("Neovim 已断开");
    }
    const previous = active;
    active = { editor, location };
    stopLayout?.();
    stopLayout = undefined;
    editor.onLocation = (next) => {
      if (closed || active?.editor !== editor) {
        return;
      }
      active.location = next;
      pi.events.emit(NEOVIM_LOCATION_CHANGED, indicator(ctx.cwd, next));
    };
    editor.onInsert = (items) => {
      if (closed || active?.editor !== editor) {
        return;
      }
      const text = items
        .map((item) => (typeof item === "string" ? item : formatReference(ctx.cwd, item).location))
        .join("\n");
      pi.events.emit(NEOVIM_INSERT, text);
    };
    editor.onClose = () => {
      if (closed || active?.editor !== editor) {
        return;
      }
      active = undefined;
      pi.events.emit(NEOVIM_LOCATION_CHANGED, undefined);
      schedule();
    };
    pi.events.emit(NEOVIM_LOCATION_CHANGED, indicator(ctx.cwd, location));
    if (previous) {
      previous.editor.onLocation = undefined;
      await release(previous.editor);
    }
  }

  async function select(automatic: boolean) {
    if (closed || (automatic && active)) {
      return;
    }
    const { candidates, otherPi, canMove } = await discover(block, automatic);
    try {
      if (closed) {
        return;
      }
      if (automatic) {
        const available = candidates.filter((c) => !c.session_id && c.declined !== sessionId);
        const hinted = available.find((c) => c.origin === block);
        if (hinted) {
          await pair(hinted, true);
        } else if (otherPi === false && available.length === 1 && !available[0]!.origin) {
          await pair(available[0]!, true);
        }
        if (block && !active && canMove) {
          stopLayout ??= watchLayout(block, schedule);
        } else if (!canMove) {
          stopLayout?.();
          stopLayout = undefined;
        }
      } else {
        if (!candidates.length) {
          return ctx.ui.notify("没有响应的 Neovim 实例", "info");
        }
        const selected = await chooseInstance(ctx, candidates, active?.editor.instance.instance_id);
        if (selected) {
          await pair(selected, false);
        }
      }
    } finally {
      for (const { editor } of candidates) {
        if (editor !== active?.editor) {
          editor.close();
        }
      }
    }
  }

  function enqueue(automatic: boolean) {
    queue = queue
      .then(() => select(automatic))
      .catch((error) => {
        if (!closed && !automatic) {
          ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
      });
    return queue;
  }

  function schedule() {
    if (active || !block || closed) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => void enqueue(true), 80);
  }

  return {
    async start() {
      if (!directory) {
        return;
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (!block) {
        return;
      }
      watcher = watch(directory, { persistent: false }, (_, name) => {
        if (!name || name.endsWith(".json")) {
          schedule();
        }
      });
      schedule();
    },
    select: () => enqueue(false),
    pairing: () => (closed || active?.editor.closed ? undefined : active),
    update(context: ExtensionContext) {
      if (!active) {
        return;
      }
      const { name, model } = metadata(pi, context);
      void active.editor.call("update", name, model).catch(() => {});
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      watcher?.close();
      stopLayout?.();
      if (active) {
        active.editor.onLocation = undefined;
        pi.events.emit(NEOVIM_LOCATION_CHANGED, undefined);
        await release(active.editor);
      }
    },
  };
}

export default function registerNeovim(pi: ExtensionAPI): void {
  let current: ReturnType<typeof session> | undefined;
  pi.events.on(REQUEST_NEOVIM_PAIRING, (reply) => {
    const pairing = current?.pairing();
    if (pairing && typeof reply === "function") {
      reply(pairing);
    }
  });
  pi.on("session_start", async (_, ctx) => {
    if (!ctx.hasUI) {
      return;
    }
    current = session(pi, ctx);
    await current.start();
  });
  pi.on("session_info_changed", (_, ctx) => current?.update(ctx));
  pi.on("model_select", (_, ctx) => current?.update(ctx));
  pi.on("session_shutdown", async () => {
    await current?.close();
    current = undefined;
  });
  pi.registerCommand("nvim", {
    description: "预览并配对 Neovim",
    handler: async () => {
      if (!current) {
        throw new Error("/nvim 需要交互式界面");
      }
      await current.select();
    },
  });
}
