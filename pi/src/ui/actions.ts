import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { hyperlink, truncateToWidth, wrapTextWithAnsi, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { ACTIVATION_DURATION_MS, beginAction, FEEDBACK_DURATION_MS, type ActionAppearance } from "./action-feedback.ts";
import { BlockPreview, inScrollback, type CodeBlockPointer } from "./block-terminal.ts";
import { buttonBounds, cursorAction } from "./code-block-pointer.ts";
import type { ViewerImage } from "./image-viewer.ts";
import { sourceLine, type FileLocation } from "./selection.ts";
import { LinkScope } from "./terminal-links.ts";

export type { FileLocation };

export interface Reference {
  source: string;
  title: string;
  parts: readonly (
    { location: FileLocation; endLine?: number; text?: string } | { location?: undefined; text: string }
  )[];
}

export type Action =
  { kind: "open"; location: FileLocation } | { kind: "copy"; text: string } | { kind: "attach"; reference: Reference };

export function referenceText({ source, title, parts }: Reference): string {
  const lines = [`${title} (${source})`];
  for (const part of parts) {
    if (part.location) {
      const { cwd, path, line } = part.location;
      const end = line && part.endLine && part.endLine > line ? `–L${part.endLine}` : "";
      lines.push(resolve(cwd, path) + (line ? `#L${line}${end}` : ""));
    }
    if (part.text !== undefined) {
      lines.push(part.text);
    }
  }
  return lines.join("\n");
}

export interface ActionHost {
  theme: Theme;
  pointer: CodeBlockPointer;
  requestRender(): void;
  file(location: FileLocation): string | undefined;
  open(url: string): Promise<void>;
  viewImages(images: readonly ViewerImage[], initial: number, signal: AbortSignal): Promise<void>;
  copy(text: string): Promise<boolean>;
  insert(text: string): boolean;
  error(message: string): void;
}

/** One owner per tool invocation or reply block, including its regular-mode event registrations. */
export class ActionScope {
  private readonly bindings = new Set<{ rendered: boolean; dispose(): void }>();
  private disposed = false;
  private viewer?: AbortController;

  constructor(
    readonly id: string,
    readonly host: ActionHost,
  ) {}

  bind(action: Action, requestRender?: () => void): ActionBinding {
    const host = requestRender ? { ...this.host, requestRender } : this.host;
    const binding = new ActionBinding(host, structuredClone(action), () => this.bindings.delete(binding));
    if (this.disposed) {
      binding.dispose();
    } else {
      this.bindings.add(binding);
    }
    return binding;
  }

  async viewImages(images: readonly ViewerImage[], initial: number) {
    if (this.disposed || this.viewer || !images[initial]) {
      return;
    }
    const viewer = (this.viewer = new AbortController());
    try {
      await this.host.viewImages(images, initial, viewer.signal);
    } catch {
      if (!this.disposed) {
        this.host.error("Could not open image");
      }
    } finally {
      this.viewer = undefined;
    }
  }

  /** Release resources when this component stops painting, including while an ancestor is folded. */
  onUnmount(release: () => void): () => void {
    const entry = {
      rendered: true,
      dispose: () => {
        this.bindings.delete(entry);
        release();
      },
    };
    if (!this.disposed) {
      this.bindings.add(entry);
    }
    return () => {
      entry.rendered = true;
    };
  }

  /** Pi rebuilds tool headers and results independently and has no unmount hook for either. */
  beginFrame(): void {
    for (const binding of this.bindings) {
      binding.rendered = false;
    }
  }

  endFrame(): void {
    for (const binding of this.bindings) {
      if (!binding.rendered) {
        binding.dispose();
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.viewer?.abort();
    for (const binding of this.bindings) {
      binding.dispose();
    }
  }
}

/** Return undefined to leave a target with the widget's own interactions. */
export interface TargetActions<T> {
  scope: ActionScope;
  version: string | number;
  resolve(target: T): Action | undefined;
}

/** A layout owns its callbacks. Moving a target may retain its binding; replacing its action cannot. */
export class TargetBindings {
  private scope?: ActionScope;
  private version?: string | number;
  private entries = new Map<string, { binding: ActionBinding; url?: string }>();

  constructor(
    private readonly requestRender?: () => void,
    private readonly canActivate?: () => boolean,
  ) {}

  update<T extends { id: string }>(targets: readonly T[], actions?: TargetActions<T>) {
    if (!actions || this.scope !== actions.scope || this.version !== actions.version) {
      this.clear();
    }
    if (!actions) {
      return;
    }
    this.scope = actions.scope;
    this.version = actions.version;
    const retained = new Set<string>();
    for (const target of targets) {
      const action = actions.resolve(target);
      if (!action) {
        continue;
      }
      const { id } = target;
      retained.add(id);
      let entry = this.entries.get(id);
      if (!entry || !isDeepStrictEqual(entry.binding.action, action)) {
        entry?.binding.dispose();
        entry = { binding: actions.scope.bind(action, this.requestRender) };
        this.entries.set(id, entry);
      }
      entry.url = entry.binding.link(this.canActivate);
    }
    for (const [id, entry] of this.entries) {
      if (retained.has(id)) {
        continue;
      }
      entry.binding.dispose();
      this.entries.delete(id);
    }
  }

  get(id: string) {
    return this.entries.get(id);
  }

  clear(): void {
    for (const { binding } of this.entries.values()) {
      binding.dispose();
    }
    this.entries.clear();
    this.scope = undefined;
  }
}

export interface ToolActions {
  forTool(toolCallId: string): ActionScope;
  /** For components with their own lifetime outside the tool renderer. */
  createScope(id: string): ActionScope;
}

export function messageScopeId(message: { customType: string; timestamp: number }): string {
  return `message:${message.customType}:${message.timestamp}`;
}

export class EditorActions implements ToolActions {
  private readonly tools = new Map<string, ActionScope>();
  private disposed = false;

  constructor(readonly host: ActionHost) {}

  createScope(id: string): ActionScope {
    return new ActionScope(id, this.host);
  }

  forTool(id: string): ActionScope {
    let scope = this.tools.get(id);
    if (!scope) {
      scope = new ActionScope(id, this.host);
      if (this.disposed) {
        scope.dispose();
      } else {
        this.tools.set(id, scope);
      }
    }
    return scope;
  }

  beginFrame(mounted: ReadonlySet<string>): void {
    for (const [id, scope] of this.tools) {
      if (mounted.has(id)) {
        scope.beginFrame();
      } else {
        scope.dispose();
        this.tools.delete(id);
      }
    }
    if (this.tools.size) {
      queueMicrotask(() => {
        for (const scope of this.tools.values()) {
          scope.endFrame();
        }
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const scope of this.tools.values()) {
      scope.dispose();
    }
    this.tools.clear();
  }
}

const failed = { open: "Could not open file", copy: "Copy failed", attach: "Draft unavailable" };

/** A binding owns one immutable action. Geometry may change without changing the action. */
export class ActionBinding {
  rendered = false;
  private disposed = false;
  private hovered = false;
  private pressed = false;
  private feedback?: ActionAppearance;
  private attempt?: object;
  private timer?: NodeJS.Timeout;
  private links?: LinkScope;
  private preview?: BlockPreview;
  private url?: string;
  private mode?: string;
  private fileUrl?: string;

  constructor(
    private readonly host: ActionHost,
    readonly action: Action,
    private readonly release: () => void,
  ) {}

  get appearance(): ActionAppearance {
    return this.feedback ?? (this.hovered ? "active" : "idle");
  }

  link(canActivate?: () => boolean): string | undefined {
    if (this.disposed) {
      return;
    }
    this.rendered = true;
    const tui = this.host.pointer.tui;
    if (this.mode !== tui?.mode) {
      this.mode = tui?.mode;
      this.pressed = false;
      this.attempt = undefined;
      this.feedback = undefined;
      this.preview?.dispose();
      this.preview = undefined;
      clearTimeout(this.timer);
    }
    if (this.action.kind === "open") {
      try {
        this.fileUrl ??= this.host.file(this.action.location);
      } catch {
        // A malformed location must not prevent the containing tool result from rendering.
        return;
      }
      return tui?.mode === "regular" ? this.fileUrl : undefined;
    }
    if (tui?.mode !== "regular") {
      this.links?.retain(new Set());
      this.url = undefined;
      return;
    }
    this.links ??= new LinkScope(tui);
    this.url = this.links.url("activate", () => {
      if (this.disposed || canActivate?.() === false) {
        return;
      }
      if (this.action.kind === "attach" && this.url && !this.preview?.visible && inScrollback(tui, this.url, 0)) {
        const title = this.host.theme.fg("mdLink", "[Attach to draft]");
        const text = referenceText(this.action.reference)
          .split("\n")
          .map((line) => sourceLine(line).expanded);
        this.preview ??= new BlockPreview(
          tui,
          this.host.theme,
          () => {
            const width = tui.terminal.columns;
            return [
              hyperlink(truncateToWidth(title, width), this.url!),
              ...text.flatMap((line) => wrapTextWithAnsi(line, width)),
            ];
          },
          () => {},
        );
        this.preview.show();
        return;
      }
      void this.activate();
    });
    return this.url;
  }

  private readonly leave = () => {
    this.hovered = false;
    if (!this.disposed) {
      this.host.requestRender();
    }
  };

  mouse(event: TuiMouseEvent, selectable: boolean, rect?: { x: number; w: number }) {
    if (this.disposed || event.type === "wheel") {
      return;
    }
    if (this.action.kind === "open" && !this.fileUrl) {
      return;
    }
    const cursor = cursorAction(event);
    if (cursor) {
      const activate = () => void this.activate();
      return this.action.kind === "open"
        ? cursor("link", activate)
        : cursor("button", activate, buttonBounds(event, rect?.x, rect?.w));
    }
    if (event.type === "move") {
      this.host.pointer.hover(this.leave, true);
      if (!this.hovered) {
        this.hovered = true;
        this.host.requestRender();
      }
      return { handled: true, render: false };
    }
    if (event.button !== "left") {
      return;
    }
    if (event.type === "press") {
      this.pressed = true;
    }
    if (event.type === "drag") {
      this.pressed = false;
    }
    // Pi synthesizes click after an unhandled press only when no selection drag occurred.
    if (event.type === "click") {
      if (this.pressed) {
        void this.activate();
      }
      this.pressed = false;
      return { handled: true };
    }
    return selectable ? undefined : { handled: true };
  }

  private async activate(): Promise<void> {
    const { host, action } = this;
    const tui = host.pointer.tui;
    if (!tui || this.disposed) {
      return;
    }
    const report = beginAction(tui);
    const attempt = (this.attempt = {});
    const mode = tui.mode;
    clearTimeout(this.timer);
    const show = (state: ActionAppearance) => {
      this.feedback = state;
      host.requestRender();
    };
    if (report) {
      report("pending", action.kind === "copy" ? "Copying" : "Attaching");
      if (this.url && !inScrollback(tui, this.url, 0)) {
        show("active");
        this.timer = setTimeout(() => {
          this.feedback = undefined;
          host.requestRender();
        }, ACTIVATION_DURATION_MS).unref();
      }
    } else {
      show("pending");
    }
    let ok = false;
    try {
      switch (action.kind) {
        case "open": {
          const url = this.fileUrl;
          if (url) {
            await host.open(url);
            ok = true;
          }
          break;
        }
        case "copy": {
          ok = await host.copy(action.text);
          break;
        }
        case "attach": {
          ok = host.insert(referenceText(action.reference));
          break;
        }
      }
    } catch {
      ok = false;
    }
    if (this.disposed || this.attempt !== attempt || tui.mode !== mode) {
      return;
    }
    if (report) {
      if (ok) {
        report("success", action.kind === "copy" ? "Copied" : "Attached");
      } else {
        report("error", failed[action.kind]);
      }
      return;
    }
    if (!ok) {
      host.error(failed[action.kind]);
    }
    show(ok ? "success" : "error");
    this.timer = setTimeout(() => {
      this.feedback = undefined;
      host.requestRender();
    }, FEEDBACK_DURATION_MS).unref();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.host.pointer.leave(this.leave);
    clearTimeout(this.timer);
    this.preview?.dispose();
    this.links?.dispose();
    this.release();
  }
}
