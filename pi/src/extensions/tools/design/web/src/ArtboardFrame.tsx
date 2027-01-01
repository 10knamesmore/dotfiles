import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, RotateCw } from "lucide-react";
import type { Artboard, DesignData, EditorMessage, Mode, RuntimeMessage } from "@pi-design/react/protocol";
import { IconButton } from "./ui";

export function isTextInput(event: KeyboardEvent) {
  // The event can come from a different window, with its own HTMLElement constructor.
  const target = event.composedPath()[0] as HTMLElement | undefined;
  return event.isComposing || target?.isContentEditable || target?.matches?.("input, textarea, select, [role=textbox]");
}

function bindEditorInput(frame: HTMLIFrameElement, signal: AbortSignal) {
  const source = frame.contentDocument?.defaultView;
  if (!source) {
    return;
  }
  const options = { capture: true, passive: false, signal };
  function forward(event: Event) {
    const pointer = event as MouseEvent;
    const rect = frame.getBoundingClientRect();
    const position = {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + (pointer.clientX * rect.width) / frame.offsetWidth,
      clientY: rect.top + (pointer.clientY * rect.height) / frame.offsetHeight,
    };
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "wheel") {
      const wheel = event as WheelEvent;
      frame.dispatchEvent(
        new WheelEvent("wheel", {
          ...position,
          ctrlKey: wheel.ctrlKey,
          deltaX: wheel.deltaX,
          deltaY: wheel.deltaY,
          deltaMode: wheel.deltaMode,
        }),
      );
    } else {
      const { scale } = event as Event & { scale: number };
      frame.dispatchEvent(Object.assign(new MouseEvent(event.type, position), { scale }));
    }
  }
  for (const type of ["wheel", "gesturestart", "gesturechange", "gestureend"]) {
    source.addEventListener(type, forward, options);
  }

  let holdingSpace = false;
  function releaseSpace() {
    if (holdingSpace) {
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space", key: " " }));
    }
    holdingSpace = false;
  }
  function shortcut(event: KeyboardEvent) {
    if (event.type === "keyup") {
      if (event.key === " " || event.code === "Space") {
        releaseSpace();
      }
      return;
    }
    if (event.defaultPrevented || isTextInput(event) || event.altKey) {
      return;
    }
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key !== "z" && key !== "y") {
        return;
      }
    } else if (!["v", "c", "h", " ", "1", "escape", "p", "tab"].includes(key)) {
      return;
    }
    // Installed runtimes also handle undo on document capture. Route each shortcut once, before it reaches them.
    event.stopPropagation();
    if (key === " ") {
      holdingSpace = true;
    }
    if (!window.dispatchEvent(new KeyboardEvent(event.type, event))) {
      event.preventDefault();
    }
  }
  source.addEventListener("keydown", shortcut, options);
  source.addEventListener("keyup", shortcut, options);
  source.addEventListener("blur", releaseSpace, { signal });
  signal.addEventListener("abort", releaseSpace, { once: true });
}

export function ArtboardFrame({
  board,
  design,
  scale,
  endpoint,
  mode,
  suspended,
  selected,
  onMessage,
}: {
  board: Artboard;
  design: DesignData;
  scale: number;
  endpoint: string;
  mode: Mode;
  suspended: boolean;
  selected: string | null;
  onMessage: (message: RuntimeMessage) => void;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(0);
  const [retry, setRetry] = useState(0);
  const [reachable, setReachable] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const forwardMessage = useEffectEvent(onMessage);
  const src = useMemo(() => {
    // A port forward can change the origin seen by the browser.
    const url = new URL(board.route || "/", new URL(endpoint).origin);
    url.searchParams.set("__pi_design", endpoint);
    url.searchParams.set("__pi_artboard", board.id);
    return url.href;
  }, [board.route, board.id, endpoint]);
  const origin = new URL(src).origin;

  useLayoutEffect(() => {
    if (suspended) {
      return;
    }
    const frame = iframe.current!;
    let listeners: AbortController | undefined;
    function load() {
      listeners?.abort();
      listeners = new AbortController();
      bindEditorInput(frame, listeners.signal);
    }
    load();
    frame.addEventListener("load", load);
    return () => {
      frame.removeEventListener("load", load);
      listeners?.abort();
    };
  }, [src, retry, suspended]);

  useLayoutEffect(() => {
    if (ready) {
      iframe.current?.contentDocument?.documentElement.style.setProperty("--pi-design-scale", String(scale));
    }
  }, [ready, scale]);

  useEffect(() => {
    function receive(event: MessageEvent<RuntimeMessage>) {
      if (event.source !== iframe.current?.contentWindow || event.origin !== origin) {
        return;
      }
      const message = event.data;
      if (!message || message.source !== "pi-design" || message.artboard !== board.id) {
        return;
      }
      if (message.type === "text" && (typeof message.element !== "string" || typeof message.text !== "string")) {
        return;
      }
      if (
        message.type === "resize" &&
        (typeof message.element !== "string" || !Number.isFinite(message.width) || !Number.isFinite(message.height))
      ) {
        return;
      }
      if (
        message.type === "bounds" &&
        (!Array.isArray(message.elements) ||
          message.elements.some(
            (item) =>
              typeof item.id !== "string" ||
              !item.rect ||
              !Object.values(item.rect).every((value) => typeof value === "number" && Number.isFinite(value)),
          ))
      ) {
        return;
      }
      if (message.type === "ready") {
        setReady((generation) => generation + 1);
      } else {
        forwardMessage(message);
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [origin, board.id]);

  const send = useEffectEvent((message: EditorMessage) => {
    if (ready) {
      iframe.current?.contentWindow?.postMessage(message, origin);
    }
  });
  useEffect(() => {
    send({ source: "pi-design", type: "design", data: design });
  }, [design, ready]);
  useEffect(() => {
    send({ source: "pi-design", type: "mode", mode });
    send({ source: "pi-design", type: "select", element: selected });
  }, [mode, selected, ready]);

  useEffect(() => {
    if (ready) {
      return;
    }
    let disposed = false;
    let previouslyReachable = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const waitTimer = setTimeout(() => setWaiting(true), 8000);
    async function probe() {
      try {
        await fetch(src, { mode: "no-cors", cache: "no-store", signal: controller.signal });
        if (disposed) {
          return;
        }
        setReachable(true);
        if (!previouslyReachable) {
          previouslyReachable = true;
          setRetry((value) => value + 1);
        }
      } catch {
        if (disposed) {
          return;
        }
        previouslyReachable = false;
        setReachable(false);
      }
      if (!disposed) {
        timer = setTimeout(() => void probe(), 1600);
      }
    }
    timer = setTimeout(() => void probe(), 1200);
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(waitTimer);
    };
  }, [src, ready]);

  let previewStatus = "Connecting preview";
  if (!reachable) {
    previewStatus = "Starting preview";
  } else if (waiting) {
    previewStatus = "Waiting for DesignProvider";
  }

  return (
    <>
      <iframe
        key={`${src}:${retry}`}
        ref={iframe}
        data-artboard-id={board.id}
        title={board.name}
        src={src}
        className="preview-frame"
        style={{ width: board.width, height: board.height }}
      />
      {!ready && (
        <div className={`preview-status ${waiting ? "waiting" : ""}`}>
          <LoaderCircle size={18} className="spin" />
          <span>{previewStatus}</span>
          {waiting && (
            <IconButton
              icon={RotateCw}
              title="Reload preview"
              onClick={() => {
                setWaiting(false);
                setRetry((value) => value + 1);
              }}
            />
          )}
        </div>
      )}
    </>
  );
}
