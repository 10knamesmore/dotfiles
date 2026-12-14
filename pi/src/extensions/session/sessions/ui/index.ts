import { openBottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import { getSelectListTheme, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, truncateToWidth } from "@earendil-works/pi-tui";
import { Picker } from "@dotfiles/pi-ui/picker/controller";
import type { Action, Context } from "@dotfiles/pi-ui/picker/types";
import { LiveReferences } from "../../../tui/editor/references/all.js";
import { openSession, sessionSource, type Reference } from "../../../tui/editor/references/sources.js";
import { run } from "../../../tui/editor/references/process.js";
import { sendToPeer, type Peer } from "../peers.js";
import { isPi, Sessions } from "./provider.js";

function compose(ctx: ExtensionContext, peer: Peer): Promise<boolean> {
  const from = { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
  return openBottomPanel<boolean>(ctx.ui, (tui, theme, keys, done) => {
    const editor = new Editor(tui, {
      borderColor: (text) => theme.fg("borderMuted", text),
      selectList: getSelectListTheme(),
    });
    let sending = false;
    let error = "";
    async function send() {
      sending = true;
      try {
        await sendToPeer(from, peer.sessionId, editor.getExpandedText());
        done(true);
      } catch (reason) {
        error = clean(reason instanceof Error ? reason.message : String(reason));
        sending = false;
        tui.requestRender();
      }
    }
    return {
      get focused() {
        return editor.focused;
      },
      set focused(value) {
        editor.focused = value;
      },
      handleInput(data) {
        if (sending) return;
        error = "";
        if (keys.matches(data, "tui.select.cancel")) done(false);
        else if (keys.matches(data, "tui.input.submit")) void send();
        else editor.handleInput(data);
      },
      render(width) {
        const target = [peer.label || peer.name, peer.sessionId, peer.group, peer.cwd].filter(Boolean).join(" · ");
        return [
          theme.fg("accent", `私信 → ${clean(target)}`),
          theme.fg("muted", "对方空闲时立即唤醒，忙时在当前回复和工具调用结束后送达。"),
          ...editor.render(width),
          error
            ? theme.fg("error", error)
            : theme.fg("dim", sending ? "发送中…" : "Enter 发送 · Shift+Enter 换行 · Esc 取消"),
        ].map((line) => truncateToWidth(line, width));
      },
      invalidate() {
        editor.invalidate();
      },
    };
  });
}

export async function jump(block: string, signal: AbortSignal) {
  const rex = (...args: string[]) => run("rex", ["--autostart=false", ...args], signal);
  const inspect = async (id: string): Promise<{ session_id: string; block: { window_id: string } }> =>
    JSON.parse(await rex("block", "inspect", "-s", id, id, "--json"));
  const source = process.env.REX_BLOCK;
  const target = await inspect(block);
  const switchSession = !source || (await inspect(source)).session_id !== target.session_id;
  const client: string[] = [];
  if (switchSession && !process.env.REX_CLIENT) {
    const { clients } = JSON.parse(await rex("client", "ls", ...(source ? ["-s", source] : []), "--json"));
    if (clients?.length !== 1) throw new Error("无法确定当前 Rex 客户端，请设置 REX_CLIENT");
    client.push("-C", clients[0].client_id);
  }
  await rex("block", "focus", "-s", block, block);
  if (switchSession) {
    await rex(
      ...client,
      "do",
      "session.select",
      `session_id=${target.session_id}`,
      `window_id=${target.block.window_id}`,
    );
  }
}

function session({ current, scope }: Context<Reference>) {
  const item = (current ?? scope)?.item;
  return isPi(item) ? item.hit.session : undefined;
}

function contact(ctx: ExtensionContext, go: boolean, done: () => void): Action<Reference> {
  return {
    key: go ? "ctrl+g" : "ctrl+s",
    async run(context, signal) {
      const peer = session(context)?.peer;
      if (!peer || peer.pid === process.pid) return "请选择另一个在线会话";
      if (go) {
        if (!peer.rexBlock) throw new Error("这个会话没有 Rex 窗格");
        await jump(peer.rexBlock, signal);
        if (!signal.aborted) done();
      } else if (await compose(ctx, peer)) return `对方已接收 · ${clean(peer.sessionId)}`;
      return undefined;
    },
  };
}

export function registerSessionsUI(pi: ExtensionAPI): void {
  pi.registerCommand("sessions", {
    description: "浏览本机 Pi 会话、搜索消息、发送私信或跳转到 Rex",
    async handler(args, ctx) {
      if (ctx.mode !== "tui") return ctx.ui.notify("/sessions 需要 Pi TUI", "error");
      await openBottomPanel<void>(ctx.ui, (tui, _theme, _keys, done) => {
        const sessions = new Sessions(pi, ctx, true);
        const live = new LiveReferences([sessions]);
        return new Picker<Reference>(
          {
            sources: [sessionSource(live, sessions)],
            query: args.trim(),
            prompt: "搜索 › ",
            inspector: {
              title: "Pi 会话",
              footer(context) {
                const item = session(context);
                return item ? [item.sessionId, item.model, item.cwd].filter(Boolean).join(" · ") : "";
              },
            },
            actions: [contact(ctx, false, done), contact(ctx, true, done)],
            open: openSession,
            preview: (ref, signal) => ref.item!.preview(signal),
            hint({ scope }) {
              const back = scope ? "h/Esc 返回 · q 关闭" : "h/Esc/q 关闭";
              return `Enter/l 上下文 · ${back} · ^S 私信 · ^G Rex · ^R 刷新 · ^D/U/F/B 预览`;
            },
            close: done,
            dispose: () => live.dispose(),
          },
          () => tui.requestRender(),
        );
      });
    },
  });
}
