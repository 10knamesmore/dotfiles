import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Check,
  CircleAlert,
  LoaderCircle,
  Moon,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  Sun,
  Undo2,
  X,
} from "lucide-react";
import { DesignConnection } from "@pi-design/react/client";
import type { ConnectionSnapshot } from "@pi-design/react/client";
import type { CommentAnchor, DesignComment, ElementBounds, Mode, Selection, State } from "@pi-design/react/protocol";
import { Canvas } from "./Canvas";
import type { CanvasHandle } from "./Canvas";
import { Comments } from "./Comments";
import type { CommentDraft } from "./Comments";
import { Inspector } from "./Inspector";
import { Layers } from "./Layers";
import { Panel, usePanels } from "./Panels";
import { Parameters } from "./Parameters";
import { Preview } from "./Preview";
import { IconButton } from "./ui";

export function App() {
  const connection = useMemo(
    () =>
      new DesignConnection(new URLSearchParams(location.search).get("service") ?? location.origin + location.pathname),
    [],
  );
  const snapshot = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
  useEffect(() => connection.start(), [connection]);
  return <Editor key={snapshot.state?.project?.id} connection={connection} snapshot={snapshot} />;
}

type Tab = "tune" | "design" | "comments";

function saveStatus(failed: boolean, pending: number, connected: boolean) {
  if (failed) {
    return { icon: <CircleAlert size={14} />, label: "Not saved" };
  }
  if (pending) {
    return { icon: <LoaderCircle className="spin" size={14} />, label: "Saving" };
  }
  if (connected) {
    return { icon: <Check size={14} />, label: "Saved" };
  }
  return { icon: <LoaderCircle className="spin" size={14} />, label: "Reconnecting" };
}

function Editor({ connection, snapshot }: { connection: DesignConnection; snapshot: ConnectionSnapshot }) {
  const { state, pending, error, failed, connected } = snapshot;
  const panels = usePanels();
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [mode, setMode] = useState<Mode>("select");
  const [tab, setTab] = useState<Tab>(() =>
    state && !state.selection.artboard && Object.keys(state.design.parameters).length ? "tune" : "design",
  );
  const [bounds, setBounds] = useState<Record<string, ElementBounds[]>>({});
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const canvas = useRef<CanvasHandle>(null);
  const boards = state?.workspace.artboards ?? [];
  const board = boards.find((item) => item.id === state?.selection.artboard);
  const preview = state?.preview_url && boards.find((item) => item.id === previewId);
  const canPreview = !!state?.preview_url && boards.length > 0 && !failed;
  const openComments = state?.workspace.comments.filter((item) => !item.resolved).length ?? 0;

  function startPreview() {
    if (canPreview) {
      setPreviewId((board ?? boards[0]).id);
    }
  }
  function chooseTab(next: Tab) {
    setTab(next);
    if (next !== "comments") {
      setMode("select");
    }
  }
  function chooseMode(next: Mode) {
    setMode(next);
    if (next === "comment") {
      setTab("comments");
      panels.show("right", true);
    } else if (tab === "comments") {
      setTab("design");
    }
  }
  function select(selection: Selection) {
    // An artboard intercepts pointerdown, so the browser can leave a field focused until it unmounts.
    if (document.activeElement instanceof HTMLElement && document.activeElement.matches("input,textarea,select")) {
      document.activeElement.blur();
    }
    setActiveComment(null);
    if (selection.artboard) {
      chooseTab("design");
    }
    void connection.select(selection);
  }
  useEffect(() => {
    if (!preview) {
      setPreviewId(null);
    }
  }, [preview]);
  useEffect(() => {
    void connection
      .request<{ theme: "dark" | "light" }>("/api/preferences")
      .then((preferences) => setTheme(preferences.theme))
      .catch((error) => connection.report(error));
  }, [connection]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    void connection.request("/api/preferences", { theme: next }).catch((error) => connection.report(error));
  }
  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if (preview || event.defaultPrevented || event.isComposing || !state?.project) {
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches("input,textarea,select") || target.isContentEditable)) {
      return;
    }
    const key = event.key.toLowerCase();
    if (event.metaKey || event.ctrlKey) {
      if (key !== "z" && key !== "y") {
        return;
      }
      event.preventDefault();
      void connection.history(event.shiftKey || key === "y" ? "redo" : "undo");
    } else if (!event.altKey && !event.repeat) {
      if (key === "p") {
        event.preventDefault();
        startPreview();
      } else if (
        key === "tab" &&
        !event.shiftKey &&
        !(target instanceof HTMLElement && target.matches(":focus-visible"))
      ) {
        event.preventDefault();
        panels.toggleAll();
      } else if (key === "escape") {
        if (!draft?.text) {
          setDraft(null);
        }
        if (mode === "comment") {
          chooseMode("select");
        }
      }
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, []);
  const receiveBounds = useCallback(
    (artboard: string, elements: ElementBounds[]) => setBounds((previous) => ({ ...previous, [artboard]: elements })),
    [],
  );
  function comment(anchor: CommentAnchor) {
    setDraft((current) => (current?.text.trim() ? { ...current, blocked: true } : { anchor, text: "" }));
    chooseMode("comment");
    setActiveComment(null);
  }
  function selectComment(comment: DesignComment) {
    setActiveComment(comment.id);
    setDraft((current) => (current?.text ? current : null));
    setTab("comments");
    panels.show("right", true);
    const selection = { artboard: comment.anchor.artboard, element: comment.anchor.element ?? null };
    void connection.select(selection);
  }
  const element = state?.selection.artboard
    ? bounds[state.selection.artboard]?.find((item) => item.id === state.selection.element)
    : undefined;
  function inspectorPanel(current: State) {
    if (tab === "tune") {
      return (
        <div className="inspector-scroll">
          <Parameters parameters={current.design.parameters} connection={connection} />
        </div>
      );
    }
    if (tab === "design") {
      return (
        <Inspector
          key={`${current.selection.artboard}:${current.selection.element}`}
          state={current}
          connection={connection}
          element={element}
          sharedCount={
            boards.filter((item) => bounds[item.id]?.some((entry) => entry.id === current.selection.element)).length
          }
        />
      );
    }
    return (
      <Comments
        state={current}
        connection={connection}
        draft={draft}
        onDraft={setDraft}
        active={activeComment}
        onActive={(item) => {
          selectComment(item);
          canvas.current?.focus(item.anchor.artboard);
        }}
      />
    );
  }
  const { icon: saveIcon, label: saveLabel } = saveStatus(failed, pending, connected);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" title="Pi Design">
          <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="8" height="8" rx="2" fill="currentColor" />
            <rect x="14" y="2" width="8" height="8" rx="2" fill="currentColor" opacity=".5" />
            <rect x="2" y="14" width="8" height="8" rx="2" fill="currentColor" opacity=".5" />
            <path d="M14 14h8v4a4 4 0 0 1-4 4h-4v-8Z" fill="currentColor" />
          </svg>
        </div>
        <span className="project-name">{state?.project?.name ?? "Pi Design"}</span>
        <span className="topbar-divider" />
        <IconButton
          icon={PanelLeft}
          title={panels.left ? "Hide artboards" : "Show artboards"}
          active={panels.left}
          onClick={() => panels.show("left", !panels.left)}
        />
        <IconButton
          icon={PanelRight}
          title={panels.right ? "Hide inspector" : "Show inspector"}
          active={panels.right}
          onClick={() => panels.show("right", !panels.right)}
        />
        <span className="topbar-divider" />
        <IconButton
          icon={Undo2}
          title="Undo · ⌘Z / Ctrl+Z"
          disabled={!state?.can_undo || pending > 0}
          onClick={() => void connection.history("undo")}
        />
        <IconButton
          icon={Redo2}
          title="Redo · ⇧⌘Z / Ctrl+Shift+Z"
          disabled={!state?.can_redo || pending > 0}
          onClick={() => void connection.history("redo")}
        />
        <div
          className={`save-status ${failed ? "save-failed" : ""}`}
          title={connected ? "Service connected" : "Reconnecting to service"}
        >
          {saveIcon}
          <span>{saveLabel}</span>
        </div>
        <IconButton
          className="theme-toggle"
          icon={theme === "dark" ? Sun : Moon}
          title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          onClick={toggleTheme}
        />
        <button
          className="toolbar-action preview-button"
          disabled={!canPreview}
          onClick={startPreview}
          title={canPreview ? `Preview ${board?.name ?? boards[0].name} from the beginning · P` : "Preview unavailable"}
        >
          <Play size={14} fill="currentColor" /> Preview <kbd>P</kbd>
        </button>
      </header>
      {error && (
        <div className="error-banner" role="alert">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button onClick={connection.retry}>Retry</button>
          {failed && <button onClick={connection.discard}>Discard edits</button>}
          {!failed && <IconButton icon={X} title="Dismiss error" onClick={connection.dismissError} />}
        </div>
      )}
      {state?.project ? (
        <main className="workspace">
          <Panel side="left" open={panels.left}>
            <Layers
              state={state}
              connection={connection}
              onSelect={select}
              bounds={bounds}
              onFocus={(id) => canvas.current?.focus(id)}
              pending={pending > 0}
            />
          </Panel>
          <Canvas
            ref={canvas}
            state={state}
            connection={connection}
            mode={mode}
            onMode={chooseMode}
            onSelect={select}
            suspended={!!preview}
            bounds={bounds}
            onBounds={receiveBounds}
            onComment={comment}
            onCommentClick={selectComment}
            activeComment={activeComment}
            draft={draft?.anchor ?? null}
          />
          <Panel side="right" open={panels.right}>
            <aside className="inspector">
              <div className="inspector-tabs">
                {(["tune", "design", "comments"] as const).map((item) => (
                  <button
                    key={item}
                    aria-pressed={tab === item}
                    className={tab === item ? "active" : ""}
                    onClick={() => chooseTab(item)}
                  >
                    {{ tune: "Tune", design: "Design", comments: "Comments" }[item]}
                    {item === "comments" && openComments > 0 && <span>{openComments}</span>}
                    {item === "comments" && draft?.text && <i title="Draft" aria-label="Draft" />}
                  </button>
                ))}
              </div>
              {inspectorPanel(state)}
            </aside>
          </Panel>
          {preview && (
            <Preview
              board={preview}
              boards={boards}
              endpoint={connection.endpoint}
              onSwitch={setPreviewId}
              onExit={() => setPreviewId(null)}
            />
          )}
        </main>
      ) : (
        <main className="empty-workspace">
          {state ? <code>/design</code> : <LoaderCircle className="spin" size={24} />}
        </main>
      )}
    </div>
  );
}
