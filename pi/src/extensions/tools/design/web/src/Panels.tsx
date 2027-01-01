import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

type Side = "left" | "right";
const compact = window.matchMedia("(max-width: 900px)");
const narrow = window.matchMedia("(max-width: 640px)");
const defaultPanels = () => ({ left: !compact.matches, right: !narrow.matches });

export function usePanels() {
  const [visible, setVisible] = useState(defaultPanels);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const resize = () => setVisible(defaultPanels());
    compact.addEventListener("change", resize);
    narrow.addEventListener("change", resize);
    return () => {
      compact.removeEventListener("change", resize);
      narrow.removeEventListener("change", resize);
    };
  }, []);
  function show(side: Side, open: boolean) {
    setHidden(false);
    setVisible((previous) => {
      if (open && compact.matches) {
        return { left: side === "left", right: side === "right" };
      }
      return { ...previous, [side]: open };
    });
  }
  function toggleAll() {
    if (!visible.left && !visible.right) {
      setVisible({ left: !compact.matches, right: true });
      setHidden(false);
    } else {
      setHidden((value) => !value);
    }
  }
  return { left: !hidden && visible.left, right: !hidden && visible.right, show, toggleAll };
}

const sizes = {
  left: { min: 180, initial: 228, max: 420, label: "Artboards" },
  right: { min: 244, initial: 292, max: 480, label: "Inspector" },
};

export function Panel({ side, open, children }: { side: Side; open: boolean; children: ReactNode }) {
  const { min, initial, max, label } = sizes[side];
  const [width, setWidth] = useState(initial);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const direction = side === "left" ? 1 : -1;
  const resize = (value: number) => setWidth(Math.round(Math.max(min, Math.min(max, value))));
  return (
    <div className={`panel-shell ${side}`} hidden={!open} style={{ width }}>
      {children}
      <div
        role="separator"
        aria-label={label}
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        title={`Resize ${label} · Double-click to reset`}
        className="panel-handle"
        onDoubleClick={() => resize(initial)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
            return;
          }
          event.preventDefault();
          resize(width + (event.key === "ArrowLeft" ? -10 : 10) * direction);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, width: event.currentTarget.parentElement!.clientWidth };
        }}
        onPointerMove={(event) => {
          if (drag.current) {
            resize(drag.current.width + (event.clientX - drag.current.x) * direction);
          }
        }}
        onLostPointerCapture={() => (drag.current = null)}
      />
    </div>
  );
}
