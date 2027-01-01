import { openBottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { Picker } from "@dotfiles/pi-ui/picker/controller";
import { errorText } from "@dotfiles/pi-ui/picker/preview";
import type { Action, Context, PickerOptions } from "@dotfiles/pi-ui/picker/types";
import { rexBlock } from "@dotfiles/pi-ui/rex";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { currentPairing } from "../../../session/neovim/api.ts";
import { neovimProvider } from "../../../session/neovim/references.ts";
import type { PreviewRenderer } from "../../../session/neovim/renderer.ts";
import { isPi, Sessions } from "../../../session/sessions/ui/provider.ts";
import { LiveReferences } from "./all.ts";
import { gitProvider } from "./git.ts";
import { ProjectEngine } from "./project/engine.ts";
import { fileInsertion, location, previewFile } from "./project/preview.ts";
import { projectSource } from "./project/source.ts";
import { rexProvider } from "./rex.ts";
import { liveSources, openSession, sessionSource, type Reference } from "./sources.ts";
import type { Candidate, Provider } from "./types.ts";

function hint({ source, current, scope, selected }: Context<Reference>) {
  const back = scope ? "Esc 返回" : "Esc 关闭";
  const item = current?.item;
  if (source.id === "pi" || isPi(item)) {
    let action = "插入 ID";
    if (selected) {
      action = "插入";
    } else if (isPi(item) && item.hit.message) {
      action = "引用原文";
    }
    return `Enter ${action} · ^O 上下文 · ^Y 仅 ID · Space 多选 · ${back} · ^D/U/F/B 预览`;
  }
  if (source.id === "files" || source.id === "grep") {
    return "Tab 移动 · Space 多选 · Alt+Space 空格 · Enter 插入 · ^R 刷新 · ^D/U/F/B 预览 · Esc 关闭";
  }
  return "Tab 移动 · Space 多选 · Enter 插入 · Esc 取消 · ^D/U/F/B 预览";
}

function references(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  renderer: PreviewRenderer,
  redraw: () => void,
  done: (text?: string) => void,
): PickerOptions<Reference> {
  const { cwd } = ctx;
  const providers: Provider[] = [];
  if (currentPairing(pi)) {
    providers.push(neovimProvider(pi, cwd, renderer));
  }
  providers.push(gitProvider(cwd));
  const block = rexBlock(ctx);
  if (block) {
    providers.push(rexProvider(block));
  }
  const sessions = new Sessions(pi, ctx);
  providers.push(sessions);
  const live = new LiveReferences(providers);
  const project = new ProjectEngine(cwd);
  const insertions = new WeakMap<Candidate, Promise<string>>();
  const text = new WeakMap<Candidate, string>();

  function insertion(item: Candidate, signal: AbortSignal) {
    let value = insertions.get(item);
    if (!value) {
      value = Promise.resolve().then(() => item.insert(signal));
      insertions.set(item, value);
      void value
        .then(
          (result) => text.set(item, result),
          (error) => {
            insertions.delete(item);
            text.set(item, errorText(error));
          },
        )
        .then(() => {
          if (!signal.aborted) {
            redraw();
          }
        });
    }
    return value;
  }

  function commit(idsOnly: boolean): Action<Reference> {
    return {
      key: idsOnly ? "ctrl+y" : "enter",
      async run({ targets, selected }, signal, deselect) {
        if (!targets.length || (idsOnly && !targets.some((ref) => isPi(ref.item)))) {
          return undefined;
        }
        const values: string[] = [];
        for (const ref of targets) {
          signal.throwIfAborted();
          const { item, file } = ref;
          if (file) {
            try {
              values.push(await fileInsertion(cwd, file, signal));
            } catch (error) {
              if (!selected) {
                throw error;
              }
              // A deleted line can no longer be toggled from the results.
              deselect(ref);
              return `已取消失效的选择 · ${errorText(error)}`;
            }
          } else {
            values.push(idsOnly && isPi(item) ? item.ids : await insertion(item, signal));
          }
        }
        if (!signal.aborted) {
          done(values.join("\n"));
        }
        return undefined;
      },
    };
  }
  return {
    sources: [
      ...liveSources(live, providers),
      sessionSource(live, sessions),
      projectSource(project, "files"),
      projectSource(project, "grep"),
    ],
    prompt: "@ ",
    literal: { key: "@", accept: () => done("@") },
    actions: [commit(false), commit(true)],
    open: openSession,
    hint,
    prepare({ item }, signal) {
      if (item && !isPi(item)) {
        void insertion(item, signal);
      }
    },
    summary({ file, item }) {
      if (file) {
        return location(file);
      }
      return isPi(item) ? item.summary : (text.get(item) ?? item.name);
    },
    preview({ file, item }, signal) {
      return file ? previewFile(cwd, file, renderer, signal) : item.preview(signal);
    },
    previewInterval({ item }) {
      if (item?.provider === "rex") {
        return 350;
      }
      if (item?.provider === "neovim") {
        return 850;
      }
      return undefined;
    },
    close: () => done(),
    dispose() {
      live.dispose();
      project.dispose();
    },
  };
}

export function pickReference(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  openingKeys: string[],
  renderer: PreviewRenderer,
): Promise<string | undefined> {
  let picker: Picker<Reference>;
  const result = openBottomPanel<string | undefined>(ctx.ui, (tui, _theme, _keys, done) => {
    const redraw = () => tui.requestRender();
    picker = new Picker(references(pi, ctx, renderer, redraw, done), redraw);
    return picker;
  });
  queueMicrotask(() => {
    while (openingKeys.length && picker && !picker.closed) {
      picker.handleInput(openingKeys.shift()!);
    }
  });
  return result;
}
