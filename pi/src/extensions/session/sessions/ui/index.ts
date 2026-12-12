import { openBottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import { getSelectListTheme, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { Picker } from "../../../tui/editor/references/picker.js";
import { run } from "../../../tui/editor/references/process.js";
import { sendToPeer, type Peer } from "../peers.js";
import { Sessions } from "./provider.js";

function compose(ctx: ExtensionContext, peer: Peer): Promise<boolean> {
  const from = { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
  return openBottomPanel<boolean>(ctx.ui, (tui, theme, keys, done) => {
    const editor = new Editor(tui, {
      borderColor: (text) => theme.fg("borderMuted", text),
      selectList: getSelectListTheme(),
    });
    let steer = false;
    let trigger = false;
    let sending = false;
    let error = "";
    async function send() {
      sending = true;
      try {
        await sendToPeer(from, peer.sessionId, editor.getExpandedText(), steer, trigger);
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
        else if (matchesKey(data, "ctrl+s")) steer = !steer;
        else if (matchesKey(data, "ctrl+t")) trigger = !trigger;
        else if (keys.matches(data, "tui.input.submit")) void send();
        else editor.handleInput(data);
      },
      render(width) {
        const busy = steer ? "工具执行完后送达" : trigger ? "当前工作结束后跟进" : "等下次运行";
        const target = [peer.sessionId, peer.name, peer.cwd].filter(Boolean).join(" · ");
        return [
          theme.fg("accent", `私信 → ${clean(target)}`),
          `Ctrl+S steer [${steer ? "开" : "关"}]   Ctrl+T trigger [${trigger ? "开" : "关"}]`,
          theme.fg("muted", `忙时：${busy} · 空闲时：${trigger ? "立即启动" : "不启动"}`),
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

async function jump(block: string, signal: AbortSignal) {
  const rex = (...args: string[]) => run("rex", ["--autostart=false", ...args], signal);
  const inspect = async (id: string): Promise<{ session_id: string; block: { window_id: string } }> =>
    JSON.parse(await rex("block", "inspect", "-s", id, id, "--json"));
  const source = process.env.REX_BLOCK;
  const target = await inspect(block);
  const switchSession = !source || (await inspect(source)).session_id !== target.session_id;
  const client: string[] = [];
  if (switchSession && source && !process.env.REX_CLIENT) {
    const { clients } = JSON.parse(await rex("client", "ls", "-s", source, "--json"));
    if (clients.length !== 1) throw new Error("无法确定当前 Rex 客户端，请设置 REX_CLIENT");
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

export function registerSessionsUI(pi: ExtensionAPI): void {
  pi.registerCommand("sessions", {
    description: "浏览本机 Pi 会话、搜索消息、发送私信或跳转到 Rex",
    async handler(args, ctx) {
      if (ctx.mode !== "tui") return ctx.ui.notify("/sessions 需要 Pi TUI", "error");
      await openBottomPanel(
        ctx.ui,
        (tui, _theme, _keys, done) =>
          new Picker(
            [],
            new Sessions(pi, ctx, true),
            () => tui.requestRender(),
            () => done(),
            {
              query: args.trim(),
              send: (peer) => compose(ctx, peer),
              jump,
            },
          ),
      );
    },
  });
}
