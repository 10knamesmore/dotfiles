import {
  forwardRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ChevronDown,
  Frame,
  Hand,
  Maximize,
  MessageCircle,
  Minus,
  MousePointer2,
  Plus,
  Scan,
  Square,
} from "lucide-react";
import type { DesignConnection } from "@pi-design/react/client";
import type {
  Artboard,
  CommentAnchor,
  DesignComment,
  ElementBounds,
  Mode,
  Rect,
  RuntimeMessage,
  Selection,
  State,
} from "@pi-design/react/protocol";
import { ArtboardFrame, isTextInput } from "./ArtboardFrame";
import { IconButton } from "./ui";
import "./canvas.css";

export interface CanvasHandle {
  fit: () => void;
  zoom: (factor: number) => void;
  focus: (artboard: string) => void;
}
interface Props {
  state: State;
  connection: DesignConnection;
  mode: Mode;
  suspended: boolean;
  onMode: (mode: Mode) => void;
  onSelect: (selection: Selection) => void;
  bounds: Record<string, ElementBounds[]>;
  onBounds: (artboard: string, elements: ElementBounds[]) => void;
  onComment: (anchor: CommentAnchor) => void;
  onCommentClick: (comment: DesignComment) => void;
  activeComment: string | null;
  draft: CommentAnchor | null;
}
interface View {
  centerX: number;
  centerY: number;
  scale: number;
}
type FitTarget = "all" | { rect: Rect; maxScale: number };
const minScale = 0.01;
const maxScale = 3;
const clampScale = (value: number) => Math.max(minScale, Math.min(maxScale, value));

function extent(boards: Artboard[]): Rect {
  const x = Math.min(...boards.map((board) => board.x));
  const y = Math.min(...boards.map((board) => board.y));
  const width = Math.max(...boards.map((board) => board.x + board.width)) - x;
  const height = Math.max(...boards.map((board) => board.y + board.height)) - y;
  return { x, y, width, height };
}

function savedView(key: string): View | null {
  try {
    const view = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      view &&
      [view.centerX, view.centerY, view.scale].every(Number.isFinite) &&
      view.scale === clampScale(view.scale)
    ) {
      return view;
    }
  } catch {
    // Storage can be unavailable in a private browsing session.
  }
  return null;
}

function useCanvasView(projectId: string | undefined, boards: Artboard[], suspended: boolean) {
  const viewport = useRef<HTMLDivElement>(null);
  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const [view, setView] = useState<View>({ centerX: 0, centerY: 0, scale: 1 });
  const current = useRef(view);
  const fitted = useRef<FitTarget | null>(null);
  const animation = useRef(0);
  const update = useCallback((next: View) => {
    current.current = next;
    setView(next);
  }, []);

  const frame = useCallback(
    (target: FitTarget, animate = true) => {
      const element = viewport.current!;
      if (!boardsRef.current.length || !element.clientWidth || !element.clientHeight) {
        return;
      }
      const { rect, maxScale } = target === "all" ? { rect: extent(boardsRef.current), maxScale: 1 } : target;
      const scale = clampScale(
        Math.min((element.clientWidth - 80) / rect.width, (element.clientHeight - 144) / rect.height, maxScale),
      );
      const next = { centerX: rect.x + rect.width / 2, centerY: rect.y + rect.height / 2 + 16 / scale, scale };
      fitted.current = target;
      cancelAnimationFrame(animation.current);
      if (!animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return update(next);
      }
      const from = current.current;
      const start = performance.now();
      function step(time: number) {
        const progress = Math.min(1, Math.max(0, (time - start) / 180));
        if (progress === 1) {
          return update(next);
        }
        const t = 1 - (1 - progress) ** 3;
        update({
          centerX: from.centerX + (next.centerX - from.centerX) * t,
          centerY: from.centerY + (next.centerY - from.centerY) * t,
          scale: from.scale + (next.scale - from.scale) * t,
        });
        animation.current = requestAnimationFrame(step);
      }
      animation.current = requestAnimationFrame(step);
    },
    [update],
  );
  const fit = useCallback(() => frame("all"), [frame]);
  const focus = useCallback(
    (id: string) => {
      const board = boardsRef.current.find((item) => item.id === id);
      if (board) {
        frame({ rect: board, maxScale: 1 });
      }
    },
    [frame],
  );
  const move = useCallback(
    (next: View) => {
      cancelAnimationFrame(animation.current);
      fitted.current = null;
      update(next);
    },
    [update],
  );
  const scroll = useCallback(
    (dx: number, dy: number) => {
      const { centerX, centerY, scale } = current.current;
      move({ centerX: centerX + dx / scale, centerY: centerY + dy / scale, scale });
    },
    [move],
  );
  const zoom = useCallback(
    (factor: number, x = 0, y = 0) => {
      const previous = current.current;
      const scale = clampScale(previous.scale * factor);
      // x and y are screen pixels from the viewport center. Keep their world point under the pointer.
      const shift = 1 / previous.scale - 1 / scale;
      move({ centerX: previous.centerX + x * shift, centerY: previous.centerY + y * shift, scale });
    },
    [move],
  );

  const hasBoards = boards.length > 0;
  const storageKey = `pi-design:viewport:${projectId}`;
  const persist = useCallback(() => {
    if (!hasBoards || !projectId) {
      return;
    }
    try {
      if (fitted.current === "all") {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, JSON.stringify(current.current));
      }
    } catch {
      // Keep navigation available when browser storage is disabled or full.
    }
  }, [hasBoards, projectId, storageKey]);
  useLayoutEffect(() => {
    if (!hasBoards) {
      return;
    }
    const saved = savedView(storageKey);
    if (saved) {
      move(saved);
    } else {
      frame("all", false);
    }
    const observer = new ResizeObserver(() => {
      if (fitted.current) {
        frame(fitted.current, false);
      }
    });
    observer.observe(viewport.current!);
    window.addEventListener("pagehide", persist);
    return () => {
      cancelAnimationFrame(animation.current);
      observer.disconnect();
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, [hasBoards, storageKey, frame, move, persist]);
  useEffect(() => {
    const timer = window.setTimeout(persist, 250);
    return () => window.clearTimeout(timer);
  }, [view, persist]);

  useLayoutEffect(() => {
    if (suspended) {
      cancelAnimationFrame(animation.current);
      return;
    }
    const element = viewport.current!;
    const controller = new AbortController();
    const options = { passive: false, signal: controller.signal };
    let gestureScale = 0;
    function zoomAt(event: MouseEvent, factor: number) {
      const rect = element.getBoundingClientRect();
      zoom(factor, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    }
    function wheel(event: WheelEvent) {
      event.preventDefault();
      let unit = 1;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        unit = 16;
      } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        unit = element.clientHeight;
      }
      if (event.ctrlKey) {
        if (!gestureScale) {
          zoomAt(event, Math.exp(-Math.max(-0.25, Math.min(0.25, event.deltaY * unit * 0.01))));
        }
      } else {
        scroll(event.deltaX * unit, event.deltaY * unit);
      }
    }
    function gesture(event: Event) {
      event.preventDefault();
      const pinch = event as MouseEvent & { scale: number };
      if (pinch.type === "gestureend") {
        gestureScale = 0;
      } else if (pinch.scale > 0) {
        if (pinch.type === "gesturechange" && gestureScale) {
          zoomAt(pinch, pinch.scale / gestureScale);
        }
        gestureScale = pinch.scale;
      }
    }
    element.addEventListener("wheel", wheel, options);
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      element.addEventListener(type, gesture, options);
    }
    return () => controller.abort();
  }, [suspended, scroll, zoom]);

  return { viewport, view, current, fit, focus, frame, zoom, scroll };
}

export const Canvas = forwardRef<CanvasHandle, Props>(function Canvas(
  {
    state,
    connection,
    mode,
    suspended,
    onMode,
    onSelect,
    bounds,
    onBounds,
    onComment,
    onCommentClick,
    activeComment,
    draft,
  },
  forwardedRef,
) {
  const projectId = state.project?.id;
  const boards = state.workspace.artboards;
  const activeBoard = boards.find((board) => board.id === state.selection.artboard);
  const { viewport, view, current, fit, focus, frame, zoom, scroll } = useCanvasView(projectId, boards, suspended);
  useImperativeHandle(forwardedRef, () => ({ fit, zoom, focus }), [fit, zoom, focus]);
  const [hand, setHand] = useState(false);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const [moving, setMoving] = useState<Artboard | null>(null);
  const cancelDrag = useRef<(() => void) | null>(null);
  const zoomControls = useRef<HTMLDivElement>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const handActive = hand || space || panning;

  function switchMode(next: Mode) {
    setHand(false);
    onMode(next);
  }
  const shortcutMode = useEffectEvent(switchMode);
  useLayoutEffect(() => {
    if (suspended) {
      return;
    }
    function blur() {
      cancelDrag.current?.();
      setSpace(false);
      setZoomOpen(false);
    }
    function key(event: KeyboardEvent) {
      if (event.type === "keyup") {
        if (event.code === "Space" || event.key === " ") {
          setSpace(false);
        }
        return;
      }
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTextInput(event)) {
        return;
      }
      switch (event.key.toLowerCase()) {
        case " ": {
          event.preventDefault();
          if (!event.repeat) {
            setSpace(true);
          }
          break;
        }
        case "h": {
          setHand(true);
          break;
        }
        case "v": {
          shortcutMode("select");
          break;
        }
        case "c": {
          shortcutMode("comment");
          break;
        }
        case "1": {
          if (!event.repeat) {
            fit();
          }
          break;
        }
        case "escape": {
          setHand(false);
          blur();
          break;
        }
        default: {
          return;
        }
      }
      setZoomOpen(false);
    }
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener("keydown", key, { signal });
    window.addEventListener("keyup", key, { signal });
    window.addEventListener("blur", blur, { signal });
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (!zoomControls.current?.contains(event.target as Node)) {
          setZoomOpen(false);
        }
      },
      { capture: true, signal },
    );
    return () => {
      controller.abort();
      blur();
    };
  }, [suspended, fit, projectId]);

  function track(event: React.PointerEvent, move: (pointer: PointerEvent) => void, finish?: () => void) {
    event.preventDefault();
    event.stopPropagation();
    cancelDrag.current?.();
    const { pointerId, currentTarget } = event;
    currentTarget.setPointerCapture(pointerId);
    const controller = new AbortController();
    const { signal } = controller;
    function cleanup() {
      controller.abort();
      if (currentTarget.hasPointerCapture(pointerId)) {
        currentTarget.releasePointerCapture(pointerId);
      }
      cancelDrag.current = null;
      setPanning(false);
      setMoving(null);
    }
    cancelDrag.current = cleanup;
    window.addEventListener("pointermove", (pointer) => pointer.pointerId === pointerId && move(pointer), { signal });
    window.addEventListener(
      "pointerup",
      (pointer) => {
        if (pointer.pointerId !== pointerId) {
          return;
        }
        cleanup();
        finish?.();
      },
      { signal },
    );
    currentTarget.addEventListener("lostpointercapture", cleanup, { signal });
    currentTarget.addEventListener("pointercancel", cleanup, { signal });
  }
  function pan(event: React.PointerEvent) {
    if (event.button !== 0 && event.button !== 1) {
      return;
    }
    let x = event.clientX;
    let y = event.clientY;
    track(event, (pointer) => {
      scroll(x - pointer.clientX, y - pointer.clientY);
      x = pointer.clientX;
      y = pointer.clientY;
    });
    setPanning(true);
  }
  function manipulate(event: React.PointerEvent, board: Artboard, resize = false) {
    if (event.button !== 0) {
      return;
    }
    let next = board;
    const { clientX, clientY } = event;
    const { scale } = current.current;
    onSelect({ artboard: board.id, element: null });
    track(
      event,
      (pointer) => {
        const dx = (pointer.clientX - clientX) / scale;
        const dy = (pointer.clientY - clientY) / scale;
        next = resize
          ? {
              ...board,
              width: Math.max(100, Math.round(board.width + dx)),
              height: Math.max(100, Math.round(board.height + dy)),
            }
          : { ...board, x: Math.round(board.x + dx), y: Math.round(board.y + dy) };
        setMoving(next);
      },
      () => {
        if (next !== board) {
          connection.edit([{ type: "artboard", artboard: next }]);
        }
      },
    );
  }
  function runtimeMessage(message: RuntimeMessage) {
    if (message.type === "bounds") {
      return onBounds(message.artboard, message.elements);
    }
    if (message.type === "text") {
      return connection.edit([{ type: "text", element: message.element, text: message.text }]);
    }
    if (message.type === "resize") {
      return connection.edit([
        { type: "style", element: message.element, style: { width: message.width, height: message.height } },
      ]);
    }
    if (message.type === "ready" || suspended) {
      return;
    }
    setZoomOpen(false);
    if (message.type === "selection") {
      onSelect({ artboard: message.artboard, element: message.element });
    } else if (message.type === "comment") {
      onComment({
        artboard: message.artboard,
        ...(message.element ? { element: message.element } : { x: message.x, y: message.y }),
      });
    }
  }
  function pinPosition(anchor: CommentAnchor) {
    const rect = bounds[anchor.artboard]?.find((item) => item.id === anchor.element)?.rect;
    if (anchor.element && !rect) {
      return null;
    }
    return {
      left: (rect ? rect.x + rect.width : (anchor.x ?? 0)) * view.scale,
      top: (rect ? rect.y : (anchor.y ?? 0)) * view.scale,
    };
  }
  function fitSelection() {
    if (!activeBoard) {
      return;
    }
    const rect = bounds[activeBoard.id]?.find((item) => item.id === state.selection.element)?.rect;
    if (!rect || !rect.width || !rect.height) {
      return focus(activeBoard.id);
    }
    frame({ rect: { ...rect, x: activeBoard.x + rect.x, y: activeBoard.y + rect.y }, maxScale });
  }
  const draftPosition = draft && pinPosition(draft);
  const x = -view.centerX * view.scale;
  const y = -view.centerY * view.scale;
  const spacing = 24 * view.scale * 2 ** Math.ceil(Math.log2(16 / (24 * view.scale)));
  const percent = Math.round(view.scale * 100);
  return (
    <div
      className={`canvas-viewport ${moving || panning ? "tracking" : ""}`}
      ref={viewport}
      inert={suspended}
      style={{
        backgroundPosition: `calc(50% + ${x}px) calc(50% + ${y}px)`,
        backgroundSize: `${spacing}px ${spacing}px`,
      }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        if (event.button === 1 || handActive) {
          pan(event);
        } else if (event.button === 0) {
          onSelect({ artboard: null, element: null });
        }
      }}
    >
      <div className="canvas-world" style={{ transform: `translate(${x}px, ${y}px)` }}>
        {boards.map((original) => {
          const board = moving?.id === original.id ? moving : original;
          const selected = activeBoard?.id === board.id;
          const width = board.width * view.scale;
          const titleBelow = boards.some((other) => {
            const gap = (board.y - other.y - other.height) * view.scale;
            return gap >= 0 && gap < 22 && other.x < board.x + board.width && other.x + other.width > board.x;
          });
          return (
            <div
              key={board.id}
              className={`artboard ${selected ? "selected" : ""}`}
              style={{
                left: board.x * view.scale,
                top: board.y * view.scale,
                width,
                height: board.height * view.scale,
              }}
            >
              <div
                className={`artboard-heading ${titleBelow ? "below" : ""}`}
                title={`${board.name} · ${board.width} × ${board.height} · Double-click to fit`}
                onPointerDown={(event) => manipulate(event, board)}
                onDoubleClick={() => focus(board.id)}
              >
                {width >= 72 && <Frame size={13} />}
                <span className="artboard-name">{board.name}</span>
                {width >= 160 && (
                  <span className="artboard-dimensions">
                    {board.width} × {board.height}
                  </span>
                )}
              </div>
              <div
                className="artboard-content"
                style={{ width: board.width, height: board.height, transform: `scale(${view.scale})` }}
              >
                {state.preview_url ? (
                  <ArtboardFrame
                    key={`${projectId}:${board.id}:${board.route}:${state.preview_url}`}
                    board={board}
                    design={state.design}
                    scale={view.scale}
                    endpoint={connection.endpoint}
                    mode={mode}
                    suspended={suspended}
                    selected={selected ? state.selection.element : null}
                    onMessage={runtimeMessage}
                  />
                ) : (
                  <div className="preview-empty">
                    <Frame size={24} />
                    <span>Preview unavailable</span>
                  </div>
                )}
              </div>
              {state.workspace.comments
                .filter((comment) => comment.anchor.artboard === board.id && !comment.resolved)
                .map((comment, index) => {
                  const position = pinPosition(comment.anchor);
                  return (
                    position && (
                      <button
                        key={comment.id}
                        className={`comment-pin ${activeComment === comment.id ? "active" : ""}`}
                        aria-label={comment.text}
                        title={comment.text}
                        style={position}
                        onClick={() => onCommentClick(comment)}
                      >
                        {index + 1}
                      </button>
                    )
                  );
                })}
              {draft?.artboard === board.id && draftPosition && (
                <span className="comment-pin draft-pin" style={draftPosition}>
                  <Plus size={14} />
                </span>
              )}
              {selected && (
                <div className="artboard-resize" onPointerDown={(event) => manipulate(event, board, true)} />
              )}
            </div>
          );
        })}
      </div>
      {handActive && <div className={`pan-shield ${panning ? "panning" : ""}`} onPointerDown={pan} />}
      <div className="canvas-tools" role="group" aria-label="Canvas tools">
        <IconButton
          icon={MousePointer2}
          title="Select · V"
          active={mode === "select" && !handActive}
          onClick={() => switchMode("select")}
        />
        <IconButton icon={Hand} title="Pan · H / Hold Space" active={handActive} onClick={() => setHand(!hand)} />
        <IconButton
          icon={MessageCircle}
          title="Comment · C"
          active={mode === "comment" && !handActive}
          onClick={() => switchMode("comment")}
        />
      </div>
      <div className="canvas-zoom" ref={zoomControls} role="group" aria-label="Zoom controls">
        <IconButton icon={Minus} title="Zoom out" disabled={view.scale === minScale} onClick={() => zoom(1 / 1.2)} />
        <button
          className="zoom-value"
          title="Zoom options"
          aria-expanded={zoomOpen}
          onClick={() => setZoomOpen(!zoomOpen)}
        >
          {percent}% <ChevronDown size={12} />
        </button>
        <IconButton icon={Plus} title="Zoom in" disabled={view.scale === maxScale} onClick={() => zoom(1.2)} />
        {zoomOpen && (
          <div
            className="zoom-popover"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setZoomOpen(false);
                zoomControls.current?.querySelector<HTMLButtonElement>(".zoom-value")?.focus();
              }
            }}
          >
            <input
              className="zoom-slider"
              type="range"
              aria-label="Canvas zoom"
              min={minScale * 100}
              max={maxScale * 100}
              step={1}
              value={percent}
              aria-valuetext={`${percent}%`}
              onChange={(event) => zoom(event.target.valueAsNumber / 100 / current.current.scale)}
            />
            <div className="zoom-actions" onClick={() => setZoomOpen(false)}>
              <button onClick={fit}>
                <Maximize size={14} /> Fit all <kbd>1</kbd>
              </button>
              <button disabled={!activeBoard} onClick={fitSelection}>
                <Scan size={14} /> Fit selection
              </button>
              <button onClick={() => zoom(1 / current.current.scale)}>
                <Square size={14} /> 100%
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
