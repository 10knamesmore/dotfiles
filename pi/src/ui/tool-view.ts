import type {
  AgentToolResult,
  ExtensionAPI,
  MessageRenderer,
  Theme,
  ThemeColor,
  ThemeStyle,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
  hyperlink,
  mixColors,
  MouseRegion,
  rgbColor,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { dispatchMouseEvent } from "@earendil-works/pi-tui/dist/tui.js";
import { ACTION_STYLES } from "./action-feedback.ts";
import { messageScopeId, type ActionScope, type ToolActions } from "./actions.ts";
import { BlockPreview, inScrollback } from "./block-terminal.ts";
import { buttonBounds, cursorAction } from "./code-block-pointer.ts";
import { Source, Stack, Text } from "./components.ts";
import { ToolImages } from "./image-strip.ts";
import { openBrowser } from "./open-browser.ts";
import { REQUEST_TOOL_ACTIONS } from "./prompt-editor.ts";
import { collectRows, type Selectable, type SelectionRows, type SourceRow } from "./selection.ts";
import { formatDuration } from "./status-format.ts";
import { linkGaps, LinkScope } from "./terminal-links.ts";

export type { ToolImages };

type RenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

/** A tool can return a receipt before the work it launched has finished. */
export interface BackgroundTask {
  status: "started" | "pending" | "running" | "completed" | "failed" | "aborted";
  startedAt?: number;
  endedAt?: number;
  error?: string;
}

export interface ToolViewContext<Args, Details> extends Omit<RenderContext, "args" | "state" | "lastComponent"> {
  args: Args;
  /** Number of path components already shown by the enclosing tree. */
  listDepth?: number;
  /** Whole seconds since execution began, only while the fullscreen timer is live. */
  elapsedSeconds?: number;
  background?: BackgroundTask;
  result?: AgentToolResult<Details>;
  images?: ToolImages;
  scope?: ActionScope;
  theme: Theme;
  state: Record<string, unknown>;
}

export interface ToolView {
  name: string;
  /** Colors apply only to the name. */
  nameStyle?: Pick<ThemeStyle, "fg" | "bg">;
  /** Whether expansion reveals content. The callback receives the body's usable width. */
  expandable?: boolean | ((width: number) => boolean);
  /** Fold a group from its header without changing the expansion of the items inside it. */
  headerFold?: { expanded: boolean; toggle(): void };
  fileDisclosure?: ReturnType<typeof fileDisclosure>;
  subject?: string | Component;
  /** Styled summary. Use an empty string if the body already carries the status. */
  status?: string;
  body?: Component;
  copies?: readonly { label: string; text: string }[];
  /** Freeform inputs such as patches have no JSON envelope. */
  rawArgs?: string;
}

export interface ToolRecord extends Selectable {
  nameColor?: ThemeStyle["fg"];
  waiting?: () => boolean;
  background?: () => BackgroundTask | undefined;
  readonly images?: ToolImages;
  listItem?: {
    readonly summary: ListSummary;
    readonly open: boolean;
    render(depth: number, subjectWidth: number, renderTool: () => readonly string[]): readonly string[];
  };
}

export interface ListSummary {
  name: string;
  nameStyle: ToolView["nameStyle"];
  file?: string;
  directories: readonly string[];
  subjectWidth(depth: number): number;
  expandable: boolean;
  failed: boolean;
}

const black = rgbColor(0, 0, 0);
const white = rgbColor(255, 255, 255);

export function nameTint(theme: Theme, token: ThemeColor): NonNullable<ToolView["nameStyle"]> {
  const hue = theme.colors[token];
  return {
    fg: mixColors(hue, theme.appearance === "dark" ? white : black, 0.2, "srgb"),
    bg: mixColors(theme.colors.toolPendingBg, hue, 0.14, "srgb"),
  };
}

export function resultText(result?: AgentToolResult<unknown>): string {
  return (
    result?.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n") ?? ""
  );
}

export function toolDuration(ms: number | undefined): string {
  if (ms === undefined) {
    return "";
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms);
}

export function toolStatus(ctx: ToolViewContext<unknown, unknown>): string {
  const { theme, isPartial, isError, executionStarted, durationMs, elapsedSeconds } = ctx;
  if (isPartial && !executionStarted) {
    return "";
  }
  if (isPartial && elapsedSeconds !== undefined) {
    return theme.fg("muted", elapsedSeconds ? formatDuration(elapsedSeconds * 1000) : "<1s");
  }
  let label = "";
  if (isPartial) {
    label = "Running";
  } else if (isError) {
    label = "Failed";
  }
  return theme.fg(isError ? "error" : "muted", [label, toolDuration(durationMs)].filter(Boolean).join(" · "));
}

export function divider(theme: Theme, label: string, action?: Selectable): Selectable {
  let x = 0;
  let y = 0;
  let size = 0;
  const rows = new Map<number, never[]>();
  return {
    render(width) {
      const control = action?.render(width)[0] ?? "";
      const separator = action && visibleWidth(label) ? theme.fg("dim", " · ") : "";
      const prefix = label + separator;
      size = visibleWidth(control);
      const cells = visibleWidth(prefix) + size;
      const rule = (length: number) => theme.fg("dim", "─".repeat(length));
      rows.clear();
      rows.set(0, []);
      if (action && cells > width) {
        x = 0;
        y = 1;
        rows.set(1, []);
        return [truncateToWidth(label, width), control];
      }
      y = 0;
      const framed = width >= cells + 5;
      x = visibleWidth(prefix) + (framed ? 3 : 0);
      if (!framed) {
        return [truncateToWidth(prefix + control, width)];
      }
      return [`${rule(2)} ${prefix}${control} ${rule(Math.max(1, Math.min(74, width) - cells - 4))}`];
    },
    handleMouse(event) {
      if (action && event.y === y && event.x >= x && event.x < x + size) {
        return dispatchMouseEvent(action, { ...event, x: event.x - x, y: 0, width: size, height: 1 });
      }
      return;
    },
    selectionRows: () => rows,
    invalidate: () => action?.invalidate(),
  };
}

/** Clip display rows after wrapping. Mouse and selection coordinates use the same slice. */
export function preview(
  child: Component,
  count: number,
  from: "start" | "end" = "start",
): Selectable & { clipped(width: number): boolean } {
  let offset = 0;
  let height = 0;
  return {
    clipped: (width) => child.render(width).length > count,
    render(width) {
      const lines = child.render(width);
      height = lines.length;
      offset = from === "end" ? Math.max(0, height - count) : 0;
      return lines.slice(offset, offset + count);
    },
    selectionRows(first = 0, last = count - 1) {
      const rows = collectRows(child, 0, offset + first, offset + Math.min(count - 1, last));
      return new Map(Array.from(rows, ([row, runs]) => [row - offset, runs]));
    },
    handleMouse: (event) => dispatchMouseEvent(child, { ...event, y: event.y + offset, height }),
    invalidate: () => child.invalidate(),
  };
}

function insetFor(width: number, columns: number) {
  return width > columns + 1 ? columns : 0;
}

/** The continuation prefix occupies the same columns as the first line's prefix. */
export function indent(child: Component, prefix: string, continuation = prefix): Selectable {
  let inset = 0;
  let source: readonly string[] | undefined;
  let padded: readonly string[] = [];
  return {
    render(width) {
      inset = insetFor(width, visibleWidth(prefix));
      const lines = child.render(width - inset);
      if (!inset) {
        return lines;
      }
      if (lines !== source) {
        source = lines;
        padded = lines.map((line, i) => (i ? continuation : prefix) + line);
      }
      return padded;
    },
    selectionRows: (first, last) => collectRows(child, inset, first, last),
    handleMouse: (event) =>
      event.x < inset && !cursorAction(event)
        ? undefined
        : dispatchMouseEvent(child, {
            ...event,
            x: event.x - inset,
            width: event.width - inset,
          }),
    invalidate: () => child.invalidate(),
  };
}

export function urlLink(scope: ActionScope | undefined, url: string, label: string): Selectable {
  const text = Text({ children: label, sourceId: scope?.id });
  if (!/^https?:\/\//i.test(url) || /[\x00-\x20\x7f-\x9f]/.test(url)) {
    return text;
  }
  const host = scope?.host;
  return {
    ...text,
    render: (width) => text.render(width).map((line) => hyperlink(host?.theme.fg("mdLink", line) ?? line, url)),
    handleMouse(event) {
      if (
        !text
          .selectionRows()
          .get(event.y)
          ?.some((run) => event.x >= run.column && event.x < run.column + run.width)
      ) {
        return;
      }
      if (event.type === "click" && event.button === "left") {
        if ((event.clickCount ?? 1) === 1) {
          void openBrowser(url).catch(() => host?.error(`Could not open ${url}`));
        }
        return { handled: true };
      }
      return;
    },
  };
}

interface FileHover {
  key: string;
  leave(): void;
  mounted(): void;
}

/** Only unclaimed moves reach the disclosure. Retain its identity when a click
 * rebuilds the row with the opposite arrow, or Pi replaces a streaming snapshot. */
export function fileDisclosure(
  { scope, theme, state }: Pick<ToolViewContext<unknown, unknown>, "scope" | "theme" | "state">,
  expanded: boolean,
  key: string,
) {
  const mark = expanded ? "▾" : "▸";
  const normal = theme.fg("accent", mark) + " ";
  const active = theme.style(mark, { fg: "accent", inverse: true, bold: true }) + " ";
  const current = () => state.fileHover as FileHover | undefined;
  return {
    expanded,
    mark() {
      const hover = current();
      if (hover?.key !== key) {
        return normal;
      }
      hover.mounted();
      return active;
    },
    hover() {
      if (!scope || scope.host.pointer.tui?.mode !== "fullscreen") {
        return;
      }
      const { pointer, requestRender } = scope.host;
      const hover = current();
      if (hover?.key === key) {
        pointer.hover(hover.leave, true);
        return { handled: true, render: false };
      }
      const leave = () => {
        delete state.fileHover;
        requestRender();
      };
      pointer.hover(leave, true);
      state.fileHover = { key, leave, mounted: scope.onUnmount(() => pointer.leave(leave)) } satisfies FileHover;
      return { handled: true, render: true };
    },
  };
}

export function clickTarget(
  scope: ActionScope | undefined,
  child: Component,
  activate: () => void,
  {
    onLink,
    enabled = () => true,
    disclosure,
    expanded = disclosure?.expanded,
  }: {
    onLink?: (url: string) => void;
    enabled?: () => boolean;
    disclosure?: ToolView["fileDisclosure"];
    expanded?: boolean;
  } = {},
): Selectable {
  let links: LinkScope | undefined;
  let mounted: (() => void) | undefined;
  let cached: { source: readonly string[]; url: string; lines: string[] } | undefined;
  const region = new MouseRegion(child, (event) => {
    const cursor = cursorAction(event);
    if (cursor && enabled()) {
      return expanded === undefined ? cursor("button", activate, buttonBounds(event)) : cursor({ expanded }, activate);
    }
    if (event.type === "move" && enabled()) {
      return disclosure?.hover();
    }
    if (event.type !== "click" || event.button !== "left" || !enabled()) {
      return;
    }
    disclosure?.hover();
    activate();
    return { handled: true };
  });
  return {
    render(width) {
      const lines = child.render(width);
      const tui = scope?.host.pointer.tui;
      if (!scope || !tui || tui.mode !== "regular" || !enabled()) {
        return lines;
      }
      links ??= new LinkScope(tui);
      mounted ??= scope.onUnmount(() => {
        links?.dispose();
        links = undefined;
        mounted = undefined;
      });
      mounted();
      const url = links.url("click", activate);
      if (!url) {
        return lines;
      }
      onLink?.(url);
      if (cached?.source !== lines || cached.url !== url) {
        cached = { source: lines, url, lines: lines.map((line) => linkGaps(line, url)) };
      }
      return cached.lines;
    },
    selectionRows: (first, last) => collectRows(child, 0, first, last),
    handleMouse(event) {
      const handled = dispatchMouseEvent(region, event);
      if (handled || event.type !== "click" || event.button !== "left") {
        return handled;
      }
      // Consume stationary clicks even on short results: Pi's outer region also toggles expansion.
      return { handled: true };
    },
    invalidate: () => child.invalidate(),
  };
}

interface Expansion {
  global: boolean;
  expanded?: boolean;
  startedAt?: number;
  args: boolean;
  list?: { depth: number; subjectWidth: number };
  hover?: { owner: Component; args: boolean; leaveArgs(): void; leave(): void };
}

type RecordContext = Pick<
  ToolViewContext<unknown, unknown>,
  | "toolCallId"
  | "theme"
  | "scope"
  | "isError"
  | "expanded"
  | "outputPad"
  | "invalidate"
  | "images"
  | "elapsedSeconds"
  | "background"
  | "listDepth"
>;

function argsButton(ctx: RecordContext, state: Expansion, anchor: (url: string) => void) {
  const { scope, theme } = ctx;
  const shown = state.args;
  const label = Text({ children: theme.fg(shown ? "accent" : "dim", "[args]"), selectable: false });
  const active = Text({
    children: theme.style("[args]", { fg: "accent", bold: true, underline: true }),
    selectable: false,
  });
  const button: Selectable = {
    render: (width) => (state.hover?.args ? active : label).render(width),
    selectionRows: () => (state.hover?.args ? active : label).selectionRows(),
    handleMouse(event) {
      const hover = state.hover;
      if (!scope || !hover || event.type !== "move") {
        return;
      }
      scope.host.pointer.hover(hover.leaveArgs, true);
      const render = !hover.args;
      hover.args = true;
      return { handled: true, render };
    },
    invalidate() {
      label.invalidate();
      active.invalidate();
    },
  };
  return clickTarget(
    scope,
    button,
    () => {
      state.args = !shown;
      ctx.invalidate();
    },
    { onLink: anchor },
  );
}

function header(
  ctx: RecordContext,
  view: ToolView,
  state: Expansion,
  raw: string | undefined,
  anchor: (url: string) => void,
): Selectable & { readonly foldable: boolean } {
  const { scope, theme } = ctx;
  const { args: argsShown } = state;
  const expanded = view.headerFold?.expanded ?? ctx.expanded;
  const inList = state.list !== undefined;
  const name = theme.style(view.name, { fg: "toolTitle", ...view.nameStyle, bold: true });
  const subject =
    typeof view.subject === "string"
      ? view.subject && Text({ children: view.subject, sourceId: `${ctx.toolCallId}:call` })
      : view.subject;
  const status = view.status ?? "";
  const metadata = visibleWidth(status) ? Text({ children: status, selectable: false }) : undefined;
  const args = raw === undefined ? undefined : argsButton(ctx, state, anchor);
  const copies = [...(view.copies ?? []), ...(argsShown && raw !== undefined ? [{ label: "args", text: raw }] : [])]
    .map(({ label, text }) => ({ label: `[copy ${label}]`, binding: scope?.bind({ kind: "copy", text }) }))
    .reverse();
  let positions: { component: Component; x: number; y: number; width: number; height: number }[] = [];
  let rows: SelectionRows = new Map();
  let foldable = false;
  return {
    get foldable() {
      return foldable;
    },
    render(width) {
      foldable =
        !!view.headerFold ||
        (typeof view.expandable === "function" ? view.expandable(width - insetFor(width, 2)) : !!view.expandable);
      const mark = foldable
        ? (view.fileDisclosure?.mark() ?? theme.fg(ctx.isError ? "error" : "accent", expanded ? "▾ " : "▸ "))
        : "  ";
      const lead = mark + (inList ? "" : name + (foldable && !expanded ? theme.fg("muted", " ⋯") : ""));
      const lines = [truncateToWidth(lead, width, "")];
      const local = new Map<number, readonly SourceRow[]>([[0, []]]);
      positions = [];
      const place = (component: Component, part: readonly string[], x: number, y: number, room: number) => {
        const bounds = collectRows(component);
        positions.push({ component, x, y, width: room, height: part.length });
        part.forEach((line, i) => {
          const previous = lines[y + i] ?? "";
          lines[y + i] = previous + " ".repeat(Math.max(0, x - visibleWidth(previous))) + line;
          const runs = bounds.get(i) ?? [];
          local.set(y + i, [...(local.get(y + i) ?? []), ...runs.map((run) => ({ ...run, column: x + run.column }))]);
        });
      };
      const inset = width >= 6 ? 2 : 0;
      if (inList && subject) {
        const room = width - inset;
        const part = subject.render(room);
        place(subject, part, inset, inset ? 0 : 1, part.length === 1 ? visibleWidth(part[0]!) : room);
      }
      for (const item of [!inList && subject, metadata]) {
        if (!item) {
          continue;
        }
        const part = item.render(width - inset);
        const row = inList ? lines.length - 1 : 0;
        const left = visibleWidth(lines[row]!);
        const size = part.length === 1 ? visibleWidth(part[0]!) : Infinity;
        const room = width - size - (args ? 8 : 0);
        const aligned = inset + (state.list?.subjectWidth ?? 0);
        const x = inList && row === 0 && aligned + 3 <= room ? Math.max(left, aligned) : left;
        const compact = inList && left + 3 > room;
        let separator = "  ";
        if (compact) {
          separator = " ";
        } else if (item === metadata) {
          separator = " · ";
        }
        if ((inList || lines.length === 1) && x + separator.length <= room + (compact && args ? 1 : 0)) {
          lines[row] += " ".repeat(x - left) + theme.fg("dim", separator);
          place(item, part, x + separator.length, row, size);
        } else {
          place(item, part, inset, lines.length, width - inset);
        }
      }
      const argsRow = inList ? lines.length - 1 : 0;
      const left = visibleWidth(lines[argsRow]!);
      const x = left + (inList && left + 8 > width ? 1 : 2);
      if (args) {
        place(
          args,
          args.render(width),
          x + 6 <= width ? x : 0,
          x + 6 <= width ? argsRow : lines.length,
          Math.min(6, width),
        );
      }
      let end = width;
      const regular = scope?.host.pointer.tui?.mode === "regular";
      const expose = argsShown || (!args && (expanded || !foldable));
      const show = !!state.hover || (expose && regular);
      let y = 0;
      const buttons: (() => void)[] = [];
      for (const { binding, label } of copies) {
        if (!binding) {
          continue;
        }
        const url = binding.link();
        const appearance = binding.appearance;
        const feedback = { success: "✓ Copied", error: "Failed", pending: "Copying", active: label, idle: label };
        const size = Math.min(width, visibleWidth(label));
        if (end - size < (y ? 0 : visibleWidth(lines[0]!) + 1)) {
          if (!expose) {
            continue;
          }
          y = lines.length;
          lines.push("");
          local.set(y, []);
          end = width;
        }
        const left = end - size;
        const top = y;
        end = left - 1;
        if (!show && (appearance === "idle" || appearance === "active")) {
          // The first move into the row reveals this button under the pointer.
          // Reserve its hover target before that repaint, without allowing a hidden click.
          if (view.fileDisclosure && !regular) {
            positions.push({
              x: left,
              y: top,
              width: size,
              height: 1,
              component: {
                render: () => [],
                invalidate() {},
                handleMouse: (event) => (event.type === "move" ? binding.mouse(event, false) : undefined),
              },
            });
          }
          continue;
        }
        const button = Text({
          children: theme.style(truncateToWidth(feedback[appearance].padEnd(size), size), ACTION_STYLES[appearance]),
          selectable: false,
        });
        button.handleMouse = (event) => binding.mouse(event, false);
        const part = button.render(width).map((line) => (url ? hyperlink(line, url) : line));
        buttons.unshift(() => place(button, part, left, top, size));
      }
      for (const draw of buttons) {
        draw();
      }
      rows = local;
      return lines;
    },
    handleMouse(event) {
      for (const { component, x, y, width, height } of positions) {
        if (event.x >= x && event.x < x + width && event.y >= y && event.y < y + height) {
          const handled = dispatchMouseEvent(component, { ...event, x: event.x - x, y: event.y - y, width, height });
          if (handled) {
            return handled;
          }
        }
      }
      return;
    },
    selectionRows: () => rows,
    invalidate() {
      if (subject) {
        subject.invalidate();
      }
      args?.invalidate();
      metadata?.invalidate();
    },
  };
}

// Pi can repaint the outgoing transcript after session_shutdown has disposed its editor.
function sessionToolActions(pi: ExtensionAPI) {
  let events: ExtensionAPI["events"] | undefined = pi.events;
  let actions: ToolActions | undefined;
  pi.on("session_shutdown", () => {
    events = undefined;
    actions = undefined;
  });
  return () => {
    if (!actions) {
      events?.emit(REQUEST_TOOL_ACTIONS, (current: ToolActions) => {
        actions = current;
      });
    }
    return actions;
  };
}

function record(
  getActions: () => ToolActions | undefined,
  ctx: RecordContext,
  state: Expansion,
  describe: () => ToolView,
  args?: () => string,
): ToolRecord {
  const { theme, invalidate } = ctx;
  if (state.global !== ctx.expanded) {
    state.global = state.expanded = ctx.expanded;
  }
  let block: Selectable | undefined;
  let mounted: (() => void) | undefined;
  let anchor: string | undefined;
  let history: { width: number; original: Selectable; overlay: BlockPreview } | undefined;
  let width = 0;
  ctx.invalidate = () => {
    const tui = ctx.scope?.host.pointer.tui;
    if (!tui) {
      block = undefined;
      return invalidate();
    }
    // Rewriting a row above the main viewport would make Pi replay the entire scrollback.
    if (!history && block && tui.mode === "regular" && anchor && inScrollback(tui, anchor, 0)) {
      const overlay = new BlockPreview(
        tui,
        theme,
        () => block?.render(width) ?? [],
        () => tui.requestRender(),
      );
      history = { width, original: block, overlay };
    }
    block = undefined;
    history?.overlay.show();
    tui.requestRender();
  };
  const build = () => {
    // Only an untouched standalone image opens by default. A later Read may turn
    // it into a list entry, without overriding a user's explicit choice.
    ctx.expanded =
      state.expanded ??
      (state.global || (ctx.listDepth === undefined && !!component.listItem && !!component.images?.enabled));
    const view = describe();
    component.nameColor = view.nameStyle?.fg ?? "toolTitle";
    // A scrollback link always describes the row that was printed, even after its preview closes.
    const expanded = ctx.expanded;
    const toggle = () => {
      state.expanded = !expanded;
      ctx.invalidate();
    };
    let raw: string | undefined;
    if (args) {
      raw = state.args ? (view.rawArgs ?? args()) : "";
    }
    const heading = header(ctx, view, state, raw, (url) => {
      anchor = url;
    });
    const stack = Stack({
      children: [
        view.headerFold
          ? clickTarget(ctx.scope, heading, view.headerFold.toggle, {
              disclosure: view.fileDisclosure,
              expanded: view.headerFold.expanded,
            })
          : heading,
        state.args &&
          raw !== undefined &&
          indent(
            Source({
              text: raw,
              language: view.rawArgs === undefined ? "json" : "diff",
              theme,
              sourceId: `${ctx.toolCallId}:args`,
            }),
            theme.fg("dim", "┆ "),
          ),
        view.body && (view.headerFold ? view.body : indent(view.body, "  ")),
      ],
    });
    return clickTarget(ctx.scope, indent(stack, " ".repeat(ctx.outputPad)), toggle, {
      onLink: args
        ? undefined
        : (url) => {
            anchor = url;
          },
      enabled: () => !view.headerFold && heading.foldable,
      disclosure: view.fileDisclosure,
      expanded,
    });
  };
  const component: ToolRecord = {
    get images() {
      return ctx.images;
    },
    render(columns) {
      width = columns;
      if (!mounted) {
        ctx.scope = getActions()?.forTool(ctx.toolCallId);
        if (ctx.scope) {
          // A streaming update paints its new component before the old one unmounts.
          if (state.hover) {
            state.hover.owner = component;
          }
          mounted = ctx.scope.onUnmount(() => {
            if (state.hover?.owner === component) {
              ctx.scope?.host.pointer.leaveBlock(state.hover.leave);
            }
            ctx.scope = undefined;
            history?.overlay.dispose();
            history = undefined;
            block = undefined;
            mounted = undefined;
          });
        }
      }
      if (ctx.listDepth !== state.list?.depth) {
        ctx.listDepth = state.list?.depth;
        block = undefined;
        history?.overlay.dispose();
        history = undefined;
      }
      if (history && (history.width !== width || ctx.scope?.host.pointer.tui?.mode !== "regular")) {
        history.overlay.dispose();
        history = undefined;
      }
      if (component.background || state.startedAt !== undefined) {
        const task = component.background?.();
        let seconds: number | undefined;
        if (ctx.scope?.host.pointer.tui?.mode === "fullscreen") {
          if (task?.status === "running" && task.startedAt !== undefined) {
            seconds = Math.floor((Date.now() - task.startedAt) / 1000);
          } else if (!task && state.startedAt !== undefined) {
            seconds = Math.floor((performance.now() - state.startedAt) / 1000);
          }
        }
        if (ctx.background?.status !== task?.status || ctx.elapsedSeconds !== seconds) {
          block = undefined;
        }
        ctx.background = task;
        ctx.elapsedSeconds = seconds;
      }
      block ??= build();
      mounted?.();
      return (history?.original ?? block).render(width);
    },
    selectionRows: (first, last) => block?.selectionRows(first, last) ?? new Map(),
    handleMouse(event) {
      const host = ctx.scope?.host;
      if (cursorAction(event)) {
        return (block && dispatchMouseEvent(block, event)) ?? { handled: true, render: false };
      }
      if (host?.pointer.tui?.mode === "fullscreen" && event.type !== "wheel") {
        if (!state.hover) {
          state.hover = {
            owner: component,
            args: false,
            leaveArgs() {
              if (!state.hover?.args) {
                return;
              }
              state.hover.args = false;
              host.requestRender();
            },
            leave() {
              if (state.hover?.args) {
                host.pointer.leave(state.hover.leaveArgs);
              }
              state.hover = undefined;
              host.requestRender();
            },
          };
          host.requestRender();
        }
        host.pointer.hoverBlock(state.hover.leave);
      }
      const result = block && dispatchMouseEvent(block, event);
      if (result || event.type !== "move") {
        return result;
      }
      host?.pointer.hover(() => {}, true);
      return { handled: true, render: false };
    },
    invalidate: () => block?.invalidate(),
  };
  return component;
}

/** A malformed saved result must not prevent opening its session. Pi's renderer guard ends before render(). */
function unformatted(ctx: RecordContext, text: string): ToolView {
  const source = Source({ text, theme: ctx.theme, sourceId: ctx.toolCallId });
  const excerpt = preview(source, 2);
  return {
    name: "Record",
    expandable: excerpt.clipped,
    status: ctx.theme.fg("warning", "Could not format this entry"),
    body: ctx.expanded ? source : excerpt,
    copies: text ? [{ label: "text", text }] : [],
  };
}

/** Pi updates both slots synchronously. Paint them as one selectable block after the result slot has run. */
export function toolView<Args, Details>(
  pi: ExtensionAPI,
  describe: (ctx: ToolViewContext<Args, Details>) => ToolView,
  {
    listSummary,
    background,
    images,
    waiting,
  }: {
    listSummary?: (ctx: ToolViewContext<Args, Details>) => ListSummary;
    background?: (ctx: ToolViewContext<Args, Details>) => BackgroundTask | undefined;
    images?: boolean;
    /** An in-flight call paused for human input, including when its section is closed. */
    waiting?: (ctx: ToolViewContext<Args, Details>) => boolean;
  } = {},
): Required<ToolRenderers> {
  const getActions = sessionToolActions(pi);
  const empty = { render: () => [], invalidate() {} };
  return {
    renderShell: "self",
    renderCall(args, theme, context) {
      const state: Expansion = (context.state.expansion ??= {
        global: context.expanded,
        args: false,
      });
      if (!context.isPartial) {
        state.startedAt = undefined;
      } else if (context.executionStarted) {
        state.startedAt ??= performance.now();
      }
      // Retaining lastComponent would chain every streaming snapshot to the next one.
      const { lastComponent: _previous, state: storage, ...current } = context;
      const ctx: ToolViewContext<Args, Details> = {
        ...current,
        args: (args ?? {}) as Args,
        theme,
        state: (storage.local ??= {}),
      };
      storage.call = ctx;
      const component = record(
        getActions,
        ctx,
        state,
        () => {
          try {
            const view = describe(ctx);
            return { ...view, status: view.status ?? toolStatus(ctx) };
          } catch {
            return unformatted(ctx, resultText(ctx.result));
          }
        },
        () => JSON.stringify(args, null, 2) ?? "{}",
      );
      if (waiting) {
        component.waiting = () => waiting(ctx);
      }
      if (background) {
        component.background = () => background(ctx);
      }
      if (listSummary) {
        let summary: { expanded: boolean; value: ListSummary } | undefined;
        component.listItem = {
          get summary() {
            const expanded = state.expanded ?? state.global;
            if (summary?.expanded !== expanded) {
              summary = { expanded, value: listSummary({ ...ctx, expanded }) };
            }
            return summary.value;
          },
          get open() {
            return (state.expanded ?? state.global) && this.summary.expandable;
          },
          render(depth, subjectWidth, renderTool) {
            // Pi may replace the renderer while applying streamed arguments in render().
            // Both snapshots share the invocation's expansion state.
            state.list = { depth, subjectWidth };
            try {
              return renderTool();
            } finally {
              state.list = undefined;
            }
          },
        };
      }
      return component;
    },
    renderResult(result, _options, _theme, context) {
      const call: ToolViewContext<Args, Details> = context.state.call;
      call.result = result as AgentToolResult<Details>;
      if (images) {
        const attachments = result.content.filter((part) => part.type === "image").filter((part) => part.data);
        if (attachments.length) {
          call.images = context.state.images = ToolImages.forResult(
            context.state.images,
            attachments,
            context.showImages,
            context.expanded,
          );
        }
      }
      return empty;
    },
  };
}

/** A delivery is a separate point in the transcript, with no invocation arguments. */
export function messageView<T>(
  pi: ExtensionAPI,
  describe: (
    message: Parameters<MessageRenderer<T>>[0],
    expanded: boolean,
    theme: Theme,
    scope?: ActionScope,
  ) => ToolView,
): MessageRenderer<T> {
  const getActions = sessionToolActions(pi);
  const states = new WeakMap<object, Expansion>();
  return (message, options, theme) => {
    const state = states.get(message) ?? {
      global: options.expanded,
      expanded: options.expanded,
      args: false,
    };
    states.set(message, state);
    const ctx: RecordContext = {
      ...options,
      theme,
      toolCallId: messageScopeId(message),
      isError: false,
      invalidate() {},
    };
    return record(getActions, ctx, state, () => {
      try {
        return describe(message, ctx.expanded, theme, ctx.scope);
      } catch {
        const text =
          typeof message.content === "string"
            ? message.content
            : resultText({ content: message.content, details: undefined });
        return unformatted(ctx, text);
      }
    });
  };
}
