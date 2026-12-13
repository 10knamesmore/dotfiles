import { Stack, Text } from "@dotfiles/pi-ui/components";
import { createExpandableMessageRenderer } from "@dotfiles/pi-ui/expandable-message";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import { PROMPT_EDITOR_CONFIGURE, type PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { collectRows, type Selectable, type SelectionRows } from "@dotfiles/pi-ui/selection";
import { sanitizeFooterText as clean, toolActivityLabel } from "@dotfiles/pi-ui/status-format";
import { LinkScope } from "@dotfiles/pi-ui/terminal-links";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Box, Container, hyperlink, truncateToWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import { plainText } from "../../../tui/editor/references/process.js";
import { listPeers, type Peer } from "../peers.js";
import { jump } from "./index.js";

type Contact = Pick<Peer, "sessionId" | "kind" | "label" | "group" | "name" | "rexBlock"> & { cwd?: string };
type Mail = Contact & { body: string };
type SendArgs = { to?: string; message?: string };
type Result = AgentToolResult<unknown> | undefined;
type ResultView = (
  result: Result,
  options: ToolRenderResultOptions,
  theme: Theme,
  context: { isError: boolean },
) => Component;

function contentText(content: string | AgentToolResult<unknown>["content"] | undefined) {
  if (typeof content === "string") return plainText(content);
  return plainText(content?.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n") ?? "");
}

function fallback(result: Result, theme: Theme, error: boolean, failure: string) {
  const text = contentText(result?.content);
  if (!error) return Text({ children: theme.fg("muted", text || "暂无结果") });
  return Text({ children: theme.fg("error", `✗ ${failure}${text ? `：${text}` : ""}`) });
}

function metadata(peer: Contact, theme: Theme) {
  const fields = [`ID ${clean(peer.sessionId)}`];
  if (peer.group) fields.push(`group ${clean(peer.group)}`);
  if (peer.cwd) fields.push(`cwd ${plainText(peer.cwd).replaceAll("\n", " ")}`);
  return Text({ children: theme.fg("dim", fields.join(" · ")) });
}

function messageBody(body: string, theme: Theme, expanded: boolean, direction: "in" | "out" | "error"): Selectable {
  const text = Text({ children: plainText(body) });
  let cache: { width: number; lines: string[]; rows: SelectionRows } | undefined;
  return {
    render(width) {
      if (cache?.width === width) return cache.lines;
      const inset = width >= 4 ? 2 : 0;
      const source = text.render(width - inset);
      const count = expanded ? source.length : Math.min(6, source.length);
      const color = direction === "error" ? colors.red : colors.sky;
      const prefix = !inset ? "" : direction === "out" ? "  " : theme.style("│ ", { fg: color });
      const lines = source
        .slice(0, count)
        .map((line) => prefix + (direction === "out" ? theme.fg("muted", line) : line));
      const rows = new Map(collectRows(text, inset, 0, count - 1));
      if (count < source.length) {
        rows.set(count, []);
        lines.push(theme.fg("dim", truncateToWidth(`… 另 ${source.length - count} 行`, width)));
      }
      cache = { width, lines, rows };
      return lines;
    },
    selectionRows: () => cache?.rows ?? new Map(),
    invalidate() {
      text.invalidate();
      cache = undefined;
    },
  };
}

function clock(time: number) {
  return new Date(time).toTimeString().slice(0, 5);
}

export function createSessionViews(pi: ExtensionAPI, context: ExtensionContext, editor?: PromptEditorApi) {
  let ctx: ExtensionContext | undefined = context;
  let pointer = editor?.blockPointer;
  let regular: { tui: TUI; links: LinkScope } | undefined;
  let pending: AbortController | undefined;
  let hovered: symbol | undefined;
  let timestamps: Map<string, number> | undefined;

  const leave = () => {
    hovered = undefined;
    pointer?.tui?.requestRender();
  };
  const reset = () => {
    pending?.abort();
    pending = undefined;
    regular?.links.dispose();
    regular = undefined;
    pointer?.leave(leave);
    timestamps = undefined;
  };
  const unsubscribe = pi.events.on(PROMPT_EDITOR_CONFIGURE, (data) => {
    pointer = (data as PromptEditorApi).blockPointer;
  });
  pi.on("session_tree", reset);
  pi.on("session_compact", reset);
  pi.on("session_shutdown", () => {
    unsubscribe();
    reset();
    pointer = undefined;
    ctx = undefined;
  });

  // Pi omits the result timestamp from renderer input. Index the branch once, only if it contains a send.
  function sentAt(toolCallId: string) {
    if (!timestamps) {
      timestamps = new Map();
      for (const entry of ctx?.sessionManager.getBranch() ?? []) {
        if (entry.type === "message" && entry.message.role === "toolResult") {
          timestamps.set(entry.message.toolCallId, entry.message.timestamp);
        }
      }
    }
    const time = timestamps.get(toolCallId) ?? Date.now();
    timestamps.set(toolCallId, time);
    return clock(time);
  }

  async function open(sessionId: string) {
    if (!ctx) return;
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    try {
      const matches = (await listPeers(signal)).filter((p) => p.sessionId === sessionId);
      signal.throwIfAborted();
      const peer = matches[0];
      if (!peer) return ctx.ui.notify(`会话 ${clean(sessionId)} 已离线`, "warning");
      if (matches.length > 1)
        return ctx.ui.notify(`会话 ${clean(sessionId)} 在多个实例中打开，请先关闭多余实例`, "warning");
      if (peer.kind !== "peer" || !peer.rexBlock) return ctx.ui.notify("该会话没有可跳转的 Rex 窗格", "warning");
      await jump(peer.rexBlock, signal);
    } catch (error) {
      if (!signal.aborted)
        ctx.ui.notify(`无法跳转：${clean(error instanceof Error ? error.message : String(error))}`, "error");
    } finally {
      if (!signal.aborted) pending = undefined;
    }
  }

  // Pi rebuilds rows without unmount callbacks. All occurrences of an ID share one immutable destination.
  function urlFor(sessionId: string) {
    const tui = pointer?.tui;
    if (tui?.mode !== "regular") return;
    if (regular?.tui !== tui) {
      regular?.links.dispose();
      regular = { tui, links: new LinkScope(tui) };
    }
    return regular.links.url(sessionId, () => void open(sessionId));
  }

  function heading(peer: Contact, theme: Theme, prefix: string, suffix: string, fg = colors.sky): Selectable {
    const id = peer.sessionId;
    const name = clean(peer.label || peer.name || "") || clean(id.length > 12 ? `…${id.slice(-8)}` : id);
    const clickable = peer.kind === "peer" && !!id && !!peer.rexBlock;
    const token = Symbol();
    let pressed = false;
    let cache: { url?: string; active: boolean; text: Selectable } | undefined;
    return {
      render(width) {
        const url = clickable ? urlFor(id) : undefined;
        const active = hovered === token;
        if (!cache || cache.url !== url || cache.active !== active) {
          const label = theme.style(name, { fg, bold: true, underline: active });
          const text = Text({
            prefix: theme.style(prefix, { fg }),
            children: url ? hyperlink(label, url) : label,
            suffix,
          });
          cache = { url, active, text };
        }
        return cache.text.render(width);
      },
      selectionRows: () => cache?.text.selectionRows() ?? new Map(),
      handleMouse(event) {
        if (!clickable || pointer?.tui?.mode !== "fullscreen") return;
        const hit = cache?.text
          .selectionRows()
          .get(event.y)
          ?.some(({ column, width }) => event.x >= column && event.x < column + width);
        if (!hit) return;
        if (event.type === "move") {
          pointer.hover(leave, true);
          const changed = hovered !== token;
          hovered = token;
          return { handled: true, render: changed };
        }
        if (event.button !== "left") return;
        // Leave the press to Pi's selection handler. It emits a click only for a stationary release.
        if (event.type === "press") pressed = true;
        if (event.type === "drag") pressed = false;
        if (event.type !== "click") return;
        if (pressed && (event.clickCount ?? 1) === 1) void open(id);
        pressed = false;
        return { handled: true, render: false };
      },
      invalidate() {
        cache = undefined;
        pressed = false;
      },
    };
  }

  const incoming = createExpandableMessageRenderer<Mail>((message, { expanded, outputPad }, theme) => {
    const error = message.customType === "pi-session-error";
    const peer = message.details;
    const box = new Box(outputPad, 0);
    if (peer?.sessionId) {
      const time = theme.fg("dim", ` · ${clock(message.timestamp)}`);
      box.addChild(heading(peer, theme, error ? "✗ 来自 " : "← 来自 ", time, error ? colors.red : colors.sky));
      if (expanded) box.addChild(metadata(peer, theme));
    }
    const body = peer?.body || contentText(message.content) || (error ? "会话发生错误" : "空消息");
    box.addChild(messageBody(body, theme, expanded, error ? "error" : "in"));
    return box;
  });
  pi.registerMessageRenderer("pi-session-message", incoming);
  pi.registerMessageRenderer("pi-session-error", incoming);

  function outgoing(args: SendArgs | undefined, theme: Theme, expanded: boolean, suffix = "", peer?: Peer) {
    const target = typeof args?.to === "string" ? clean(args.to) : "";
    return Stack({
      children: [
        peer?.sessionId
          ? heading(peer, theme, "→ 发给 ", suffix, colors.mauve)
          : Text({ children: theme.style(`→ 发给 ${target || "…"}`, { fg: colors.mauve }) + suffix }),
        expanded && !!peer?.sessionId && metadata(peer, theme),
        typeof args?.message === "string" && messageBody(args.message, theme, expanded, "out"),
      ],
    });
  }

  function sendCall(args: SendArgs | undefined, theme: Theme, { isPartial, expanded }: ToolRenderResultOptions) {
    // Once the result arrives it owns both the resolved name and the message body.
    return isPartial ? outgoing(args, theme, expanded) : new Container();
  }

  function sendResult(
    result: Result,
    { expanded, isPartial }: ToolRenderResultOptions,
    theme: Theme,
    { args, toolCallId, isError }: { args?: SendArgs; toolCallId: string; isError: boolean },
  ) {
    const failed = isError || !!result?.isError;
    if (isPartial) return result?.content?.length ? fallback(result, theme, failed, "发送失败") : new Container();
    const peer = (result?.details as { peer?: Peer } | undefined)?.peer;
    const accepted = !!peer?.sessionId && !!peer.kind && !failed;
    const time = theme.fg("dim", ` · ${sentAt(toolCallId)}`);
    const receipt = accepted ? theme.style(" ✓", { fg: colors.mauve }) : "";
    const message = outgoing(args, theme, expanded, time + receipt, peer);
    return accepted ? message : Stack({ children: [message, fallback(result, theme, failed, "发送失败")] });
  }

  const spawnResult: ResultView = (result, { expanded, isPartial }, theme, { isError }) => {
    const peer = result?.details as (Contact & { status: string }) | undefined;
    const failed = isError || !!result?.isError;
    if (!peer?.sessionId || !peer.kind || !peer.status || isPartial)
      return fallback(result, theme, failed, "启动会话失败");
    return Stack({
      children: [
        heading(peer, theme, "↗ ", theme.fg("muted", ` · ${clean(peer.kind)} · ${clean(peer.status)}`)),
        expanded && metadata(peer, theme),
        failed && fallback(result, theme, true, "启动会话失败"),
      ],
    });
  };

  const listResult: ResultView = (result, { expanded, isPartial }, theme, { isError }) => {
    const peers = (result?.details as { peers?: Peer[] } | undefined)?.peers;
    const failed = isError || !!result?.isError;
    if (!Array.isArray(peers) || failed || isPartial || peers.some((peer) => !peer?.sessionId))
      return fallback(result, theme, failed, "查询会话失败");
    if (!peers.length) return Text({ children: theme.fg("muted", "暂无在线会话") });
    return Stack({
      children: peers.map((peer) => {
        const work = peer.activity?.work;
        const state = peer.lastError
          ? "✗ 执行失败"
          : work?.kind === "tool"
            ? toolActivityLabel(work.tools)
            : work?.kind;
        const status = [peer.pid === process.pid && "当前", peer.kind, state].filter(Boolean).join(" · ");
        return Stack({
          children: [
            heading(peer, theme, "", theme.fg(peer.lastError ? "error" : "muted", ` · ${clean(status)}`)),
            expanded && metadata(peer, theme),
            expanded && !!peer.lastError && Text({ children: theme.fg("error", clean(peer.lastError)) }),
          ],
        });
      }),
    });
  };

  return { sendCall, sendResult, spawnResult, listResult };
}
