import { cursorAction } from "@dotfiles/pi-ui/code-block";
import { Row, Stack, Text } from "@dotfiles/pi-ui/components";
import { PROMPT_EDITOR_CONFIGURE, type PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { jumpToRexBlock } from "@dotfiles/pi-ui/rex";
import type { Selectable } from "@dotfiles/pi-ui/selection";
import {
  formatDuration,
  plainText,
  sanitizeFooterText as clean,
  toolActivityLabel,
} from "@dotfiles/pi-ui/status-format";
import { LinkScope } from "@dotfiles/pi-ui/terminal-links";
import {
  divider,
  fileDisclosure,
  messageView,
  nameTint,
  preview,
  resultText,
  toolStatus,
  toolView,
  type ListSummary,
  type ToolView,
  type ToolViewContext,
} from "@dotfiles/pi-ui/tool-view";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { hyperlink, truncateToWidth, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import type { SubagentRunner } from "../../../workflow/subagent-workflow/src/runner/runner.ts";
import type { NavigatorOpenTarget } from "../../../workflow/subagent-workflow/src/ui/navigator/navigator.ts";
import { listPeers, type Peer } from "../peers.js";
import type { SendArgs, SendDetails, SessionsArgs, SessionsDetails, SpawnArgs, SpawnDetails } from "../tools.js";

type Contact = Pick<
  Peer,
  "sessionId" | "kind" | "label" | "name" | "group" | "cwd" | "rexBlock" | "parentSessionId" | "model" | "thinkingLevel"
>;
type Mail = Contact & { body: string };
type Heading = (peer: Contact, theme: Theme, target?: NavigatorOpenTarget) => Selectable;
type SessionViewRuntime = {
  ctx: ExtensionContext;
  runner: SubagentRunner;
  launching: ReadonlyMap<string, string>;
  openTask: (target: NavigatorOpenTarget) => void;
};

function clock(time: number) {
  return new Date(time).toTimeString().slice(0, 8);
}

function nameOf(peer: Contact) {
  const id = peer.sessionId;
  return clean(peer.label || peer.name || "") || clean(id.length > 12 ? `…${id.slice(-8)}` : id);
}

function kindOf(kind: Contact["kind"]) {
  return kind === "peer" ? "Peer" : "Subagent";
}

function metadata(peer: Contact, theme: Theme) {
  const model = [peer.model, peer.thinkingLevel].filter(Boolean).join(" · ");
  const lines = [
    `ID  ${clean(peer.sessionId)}`,
    peer.group && `Group  ${clean(peer.group)}`,
    peer.cwd && `CWD  ${plainText(peer.cwd).replaceAll("\n", " ")}`,
    model && `Model  ${clean(model)}`,
    peer.parentSessionId && `Parent  ${clean(peer.parentSessionId)}`,
  ];
  return Text({ children: theme.fg("dim", lines.filter(Boolean).join("\n")) });
}

const messageRows = 6;

function messageBody(text: string, theme: Theme, error = false) {
  return Text({ children: theme.fg(error ? "error" : "text", plainText(text)) });
}

function messagePreview(text: string, theme: Theme, expanded: boolean, error = false) {
  const body = messageBody(text, theme, error);
  const excerpt = preview(body, messageRows);
  return { body: expanded ? body : excerpt, expandable: excerpt.clipped };
}

function fallback(ctx: ToolViewContext<unknown, unknown>) {
  const text = resultText(ctx.result);
  if (text) {
    return messageBody(text, ctx.theme, ctx.isError);
  }
  if (ctx.isError) {
    return Text({ children: ctx.theme.fg("error", "No error details available.") });
  }
  return undefined;
}

function renderSend(ctx: ToolViewContext<SendArgs, SendDetails>, heading: Heading): ToolView {
  const { args, result, theme, expanded, isPartial, isError } = ctx;
  const peer = result?.details?.peer;
  const accepted = !isPartial && !isError && !!peer?.sessionId && !!peer.kind;
  const message = typeof args.message === "string" ? args.message : "";
  let id = "";
  if (accepted) {
    id = peer.sessionId;
  } else if (typeof args.to === "string") {
    id = args.to;
  }
  const time = result?.details?.acceptedAt;
  const content = message ? messagePreview(message, theme, expanded) : undefined;
  return {
    name: "→ Send",
    expandable: accepted || content?.expandable,
    nameStyle: nameTint(theme, "customMessageLabel"),
    subject: accepted ? heading(peer, theme) : clean(id),
    status: accepted ? theme.fg("muted", time ? `Accepted · ${clock(time)}` : "Accepted") : undefined,
    body: Stack({
      children: [content?.body, expanded && accepted && metadata(peer, theme), !accepted && fallback(ctx)],
    }),
    copies: [...(message ? [{ label: "text", text: message }] : []), ...(id ? [{ label: "id", text: id }] : [])],
  };
}

type SpawnContext = ToolViewContext<SpawnArgs, SpawnDetails>;

function spawnInfo({ args, result, theme, isPartial, isError }: SpawnContext) {
  const receipt = result?.details;
  const peer = !isPartial && !isError && receipt?.status === "started" && receipt.sessionId ? receipt : undefined;
  const prompt = typeof args.prompt === "string" ? args.prompt : "";
  const label =
    clean(peer?.label || (typeof args.label === "string" ? args.label : "")) || truncateToWidth(clean(prompt), 36, "…");
  return {
    peer,
    prompt,
    label,
    expandable: !!(peer || prompt),
    name: "Spawn",
    nameStyle: nameTint(theme, "customMessageLabel"),
  };
}

function spawnSummary(ctx: SpawnContext): ListSummary {
  const { label, expandable, name, nameStyle } = spawnInfo(ctx);
  return { name, nameStyle, directories: [], subjectWidth: () => visibleWidth(label), expandable, failed: ctx.isError };
}

function spawnStatus(ctx: SpawnContext) {
  const { args, background: task, theme, elapsedSeconds } = ctx;
  const tier = typeof args.model === "string" ? clean(args.model) : "";
  const fields = tier ? [theme.fg("muted", tier)] : [];
  if (!task) {
    fields.push(toolStatus(ctx));
  } else if (task.status === "started") {
    fields.push(theme.fg("muted", `${kindOf(args.kind)} · Started`));
  } else if (task.status === "pending") {
    fields.push(theme.fg("muted", "Queued"));
  } else {
    if (task.status === "failed") {
      fields.push(theme.fg("error", "Failed"));
    }
    if (task.status === "aborted") {
      fields.push(theme.fg("warning", "Aborted"));
    }
    let seconds = elapsedSeconds;
    if (task.endedAt !== undefined && task.startedAt !== undefined) {
      seconds = (task.endedAt - task.startedAt) / 1000;
    }
    if (seconds !== undefined) {
      fields.push(theme.fg("muted", seconds < 1 ? "<1s" : formatDuration(seconds * 1000)));
    } else if (task.status === "running") {
      fields.push(theme.fg("muted", "Running"));
    }
  }
  return fields.filter(Boolean).join(theme.fg("dim", " · "));
}

function renderSpawn(ctx: SpawnContext, heading: Heading): ToolView {
  const { theme, expanded, background } = ctx;
  const { peer, prompt, label, expandable, name, nameStyle } = spawnInfo(ctx);
  const target =
    peer?.kind === "subagent" && background && background.status !== "started"
      ? { runId: peer.sessionId, childId: peer.sessionId }
      : undefined;
  return {
    name,
    nameStyle,
    expandable,
    fileDisclosure: expandable && !ctx.isError ? fileDisclosure(ctx, expanded, ctx.toolCallId) : undefined,
    subject: peer ? heading({ ...peer, label }, theme, target) : label,
    status: spawnStatus(ctx),
    body: Stack({
      children: [
        expanded && !!prompt && messageBody(prompt, theme),
        expanded && peer && metadata(peer, theme),
        expanded && !!background?.error && messageBody(background.error, theme, true),
        !peer && fallback(ctx),
      ],
    }),
    copies: [
      ...(prompt ? [{ label: "prompt", text: prompt }] : []),
      ...(peer ? [{ label: "id", text: peer.sessionId }] : []),
    ],
  };
}

function activityLabel(peer: Peer) {
  if (peer.lastError) {
    return "Failed";
  }
  const work = peer.activity?.work;
  if (!work) {
    return "";
  }
  if (work.kind === "tool") {
    return toolActivityLabel(work.tools);
  }
  if (work.kind === "ready") {
    return "Idle";
  }
  return work.kind[0]!.toUpperCase() + work.kind.slice(1);
}

function renderSessions(ctx: ToolViewContext<SessionsArgs, SessionsDetails>, heading: Heading): ToolView {
  const { args, result, theme, expanded } = ctx;
  const details = result?.details;
  const action = typeof args.action === "string" ? clean(args.action) : "";
  const group = typeof args.group === "string" ? clean(args.group) : "All groups";
  const subject = action === "list" ? group : action.charAt(0).toUpperCase() + action.slice(1);
  const header = { name: "Sessions", nameStyle: nameTint(theme, "customMessageLabel"), subject };
  if (
    ctx.isPartial ||
    ctx.isError ||
    !Array.isArray(details?.peers) ||
    details.peers.some((peer) => !peer?.sessionId)
  ) {
    return { ...header, body: fallback(ctx) };
  }
  const { peers, capturedAt, selfPid } = details;
  const count = peers.filter((peer) => peer.kind === "peer").length;
  const children = peers.length - count;
  const summary = [
    (count || !children) && `${count} peer${count === 1 ? "" : "s"}`,
    children && `${children} subagent${children === 1 ? "" : "s"}`,
    capturedAt && clock(capturedAt),
  ];
  const rows = peers.map((peer) => {
    const current = peer.pid === selfPid;
    const state = [
      kindOf(peer.kind),
      current && "Current",
      (!current || expanded || !!peer.lastError) && activityLabel(peer),
    ];
    const questions = peer.activity?.questions?.total;
    if (questions) {
      state.push(`${questions} question${questions === 1 ? "" : "s"}`);
    }
    return Stack({
      children: [
        Row({
          children: [
            heading(peer, theme),
            Text({ children: theme.fg(peer.lastError ? "error" : "muted", `  ${state.filter(Boolean).join(" · ")}`) }),
          ],
        }),
        expanded && metadata(peer, theme),
        expanded && !!peer.lastError && messageBody(peer.lastError, theme, true),
        expanded && !!peer.profile && messageBody(peer.profile, theme),
      ],
    });
  });
  const list = Stack({ children: rows });
  return {
    ...header,
    expandable: peers.length > 0,
    status: "",
    body: Stack({
      children: [divider(theme, theme.fg("muted", summary.filter(Boolean).join(" · "))), list],
    }),
  };
}

export function registerSessionRenderers(pi: ExtensionAPI) {
  let runtime: SessionViewRuntime | undefined;
  let pointer: PromptEditorApi["blockPointer"] | undefined;
  let regular: { tui: TUI; links: LinkScope } | undefined;
  let pending: AbortController | undefined;
  let hovered: symbol | undefined;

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
    runtime = undefined;
  });

  async function open(sessionId: string) {
    if (!runtime) {
      return;
    }
    const { ctx } = runtime;
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    try {
      const matches = (await listPeers(signal)).filter((p) => p.sessionId === sessionId);
      signal.throwIfAborted();
      const peer = matches[0];
      if (!peer) {
        return ctx.ui.notify(`Session ${clean(sessionId)} is offline.`, "warning");
      }
      if (matches.length > 1) {
        return ctx.ui.notify(
          `Session ${clean(sessionId)} is open in multiple instances. Close the extras first.`,
          "warning",
        );
      }
      if (peer.kind !== "peer" || !peer.rexBlock) {
        return ctx.ui.notify("This session has no Rex pane.", "warning");
      }
      await jumpToRexBlock(peer.rexBlock, signal);
    } catch (error) {
      if (!signal.aborted) {
        ctx.ui.notify(
          `Could not open Rex pane: ${clean(error instanceof Error ? error.message : String(error))}`,
          "error",
        );
      }
    } finally {
      if (!signal.aborted) {
        pending = undefined;
      }
    }
  }

  // Pi rebuilds rows without unmount callbacks. All occurrences of an ID share one immutable destination.
  function urlFor(sessionId: string, activate: () => void) {
    const tui = pointer?.tui;
    if (tui?.mode !== "regular") {
      return;
    }
    if (regular?.tui !== tui) {
      regular?.links.dispose();
      regular = { tui, links: new LinkScope(tui) };
    }
    return regular.links.url(sessionId, activate);
  }

  function heading(peer: Contact, theme: Theme, target?: NavigatorOpenTarget): Selectable {
    const id = peer.sessionId;
    const name = nameOf(peer);
    if (!target && (peer.kind !== "peer" || !id || !peer.rexBlock)) {
      return Text({ children: theme.fg("text", name) });
    }
    const activate = target ? () => runtime?.openTask(target) : () => void open(id);
    const token = Symbol();
    let pressed = false;
    let cache: { url?: string; active: boolean; text: Selectable } | undefined;
    return {
      render(width) {
        const url = urlFor(id, activate);
        const active = hovered === token;
        if (!cache || cache.url !== url || cache.active !== active) {
          const label = theme.style(name, { fg: "mdLink", underline: active });
          const text = Text({ children: url ? hyperlink(label, url) : label });
          cache = { url, active, text };
        }
        return cache.text.render(width);
      },
      selectionRows: () => cache?.text.selectionRows() ?? new Map(),
      handleMouse(event) {
        if (pointer?.tui?.mode !== "fullscreen") {
          return;
        }
        const hit = cache?.text
          .selectionRows()
          .get(event.y)
          ?.some(({ column, width }) => event.x >= column && event.x < column + width);
        if (!hit) {
          return;
        }
        const cursor = cursorAction(event);
        if (cursor) {
          return cursor("link", activate);
        }
        if (event.type === "move") {
          pointer.hover(leave, true);
          const changed = hovered !== token;
          hovered = token;
          return { handled: true, render: changed };
        }
        if (event.button !== "left") {
          return;
        }
        // Leave the press to Pi's selection handler. It emits a click only for a stationary release.
        if (event.type === "press") {
          pressed = true;
        }
        if (event.type === "drag") {
          pressed = false;
        }
        if (event.type !== "click") {
          return;
        }
        if (pressed && (event.clickCount ?? 1) === 1) {
          activate();
        }
        pressed = false;
        return { handled: true, render: false };
      },
      invalidate() {
        cache = undefined;
        pressed = false;
      },
    };
  }

  const incoming = messageView<Mail>(pi, (message, expanded, theme) => {
    const error = message.customType === "pi-session-error";
    const peer = message.details;
    const status = [peer?.kind && kindOf(peer.kind), clock(message.timestamp)].filter(Boolean).join(" · ");
    const content =
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    const text = peer?.body || content || (error ? "Session failed." : "Empty message.");
    const contentView = messagePreview(text, theme, expanded, error);
    return {
      name: error ? "Error" : "← Message",
      expandable: !!peer?.sessionId || contentView.expandable,
      nameStyle: nameTint(theme, error ? "error" : "customMessageLabel"),
      subject: peer?.sessionId ? heading(peer, theme) : undefined,
      status: theme.fg(error ? "error" : "muted", status),
      body: Stack({
        children: [contentView.body, expanded && !!peer?.sessionId && metadata(peer, theme)],
      }),
      copies: [{ label: "text", text }, ...(peer?.sessionId ? [{ label: "id", text: peer.sessionId }] : [])],
    };
  });
  pi.registerMessageRenderer("pi-session-message", incoming);
  pi.registerMessageRenderer("pi-session-error", incoming);

  const sessions = toolView<SessionsArgs, SessionsDetails>(pi, (ctx) => renderSessions(ctx, heading));
  const send = toolView<SendArgs, SendDetails>(pi, (ctx) => renderSend(ctx, heading));
  const spawn = toolView<SpawnArgs, SpawnDetails>(pi, (ctx) => renderSpawn(ctx, heading), {
    listSummary: spawnSummary,
    background({ toolCallId, result, isError, isPartial }) {
      if (isPartial) {
        const id = runtime?.launching.get(toolCallId);
        return id ? runtime?.runner.directTask(id) : undefined;
      }
      const receipt = result?.details;
      if (isError || receipt?.status !== "started" || !receipt.sessionId) {
        return;
      }
      if (receipt.kind === "subagent") {
        return runtime?.runner.directTask(receipt.sessionId) ?? receipt;
      }
      return receipt;
    },
  });
  pi.registerToolRenderer((name, next) => {
    if (name === "sessions") {
      return sessions;
    }
    if (name === "session_send") {
      return send;
    }
    if (name === "session_spawn") {
      return spawn;
    }
    return next();
  });

  return (current: SessionViewRuntime) => {
    runtime = current;
  };
}
