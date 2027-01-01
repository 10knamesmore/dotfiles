import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, RotateCcw } from "lucide-react";
import type { Artboard } from "@pi-design/react/protocol";

interface Props {
  board: Artboard;
  boards: Artboard[];
  endpoint: string;
  onSwitch: (id: string) => void;
  onExit: () => void;
}

export function Preview({ board, boards, endpoint, onSwitch, onExit }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState(0);
  const [scale, setScale] = useState(1);
  // A standalone document starts at the original route without editor event handlers.
  const url = new URL(board.route || "/", new URL(endpoint).origin);
  const restart = () => setRun((n) => n + 1);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  useLayoutEffect(() => {
    const target = stage.current!;
    function fit() {
      setScale(Math.min(1, target.clientWidth / board.width, target.clientHeight / board.height));
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(target);
    return () => observer.disconnect();
  }, [board.width, board.height]);

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (event.key === "Escape") {
      if (target?.closest?.("dialog[open]") && target.ownerDocument !== document) {
        return;
      }
      event.preventDefault();
      onExit();
    } else if (
      event.key.toLowerCase() === "p" &&
      !target?.isContentEditable &&
      !target?.matches?.("input,textarea,select")
    ) {
      event.preventDefault();
      restart();
    }
  }

  return (
    <dialog
      ref={dialog}
      className="playback"
      aria-label="Interactive preview"
      onKeyDown={(event) => keyboard(event.nativeEvent)}
      onCancel={(event) => {
        event.preventDefault();
        onExit();
      }}
    >
      <header className="topbar">
        <button className="toolbar-action" title="Exit preview · Esc" onClick={onExit}>
          <ArrowLeft size={16} /> Exit preview <kbd>Esc</kbd>
        </button>
        <span className="topbar-divider" />
        <select aria-label="Preview artboard" value={board.id} onChange={(event) => onSwitch(event.target.value)}>
          {boards.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <span className="playback-size">
          {board.width} × {board.height} · {Math.round(scale * 100)}%
        </span>
        <button className="toolbar-action restart" title="Restart from the beginning · P" onClick={restart}>
          <RotateCcw size={15} /> Replay <kbd>P</kbd>
        </button>
        <a
          className="icon-button"
          title="Open in new tab"
          aria-label="Open in new tab"
          href={url.href}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink size={16} />
        </a>
      </header>
      <div ref={stage} className="playback-stage">
        <iframe
          key={JSON.stringify([board.id, url.href, run])}
          title={`Preview · ${board.name}`}
          src={url.href}
          style={{ width: board.width, height: board.height, transform: `translate(-50%, -50%) scale(${scale})` }}
          onLoad={(event) => {
            const frame = event.currentTarget;
            frame.contentDocument?.defaultView?.addEventListener("keydown", keyboard);
            frame.focus();
          }}
        />
      </div>
    </dialog>
  );
}
