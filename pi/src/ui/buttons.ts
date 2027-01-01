import type { Theme, ThemeStyle } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { CodeBlockPointer } from "./code-block-pointer.ts";
import { ACTION_STYLES } from "./action-feedback.ts";

interface Point {
  x: number;
  y: number;
}

export type ButtonEvent = Pick<TuiMouseEvent, "x" | "y" | "type" | "button"> &
  Partial<Pick<TuiMouseEvent, "screenX" | "screenY">>;

interface Button<T> extends Point {
  id: string;
  label: string;
  owner?: T;
  style?: ThemeStyle;
  width?: number;
  activate(at: Point): void;
}

type Target<T> = Button<T> & { width: number };

function same<T>(a: Target<T> | undefined, b: Target<T> | undefined) {
  return (
    a === b || (!!a && !!b && a.id === b.id && a.owner === b.owner && a.x === b.x && a.y === b.y && a.width === b.width)
  );
}

/** Render and hit-test a group of single-line controls in the same coordinate space. */
export class Buttons<T = never> {
  private readonly targets: Target<T>[] = [];
  private down?: Target<T>;
  private hot?: Target<T>;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly pointer: CodeBlockPointer,
    private readonly onHover?: (owner: T | undefined) => void,
  ) {}

  get hovered() {
    return this.hot;
  }

  get length() {
    return this.targets.length;
  }

  begin() {
    this.targets.length = 0;
  }

  button(button: Button<T>) {
    const { label, style = ACTION_STYLES.idle } = button;
    const target = { ...button, width: button.width ?? visibleWidth(label) };
    this.targets.push(target);
    if (!same(target, this.hot)) {
      return this.theme.style(label, style);
    }
    const fg = style.fg === "error" || style.fg === "success" ? style.fg : "accent";
    return this.theme.style(
      label,
      this.down ? { fg, bold: true, inverse: true } : { fg, bg: "selectedBg", bold: true, underline: true },
    );
  }

  private update(hot?: Target<T>, down?: Target<T>) {
    if (same(hot, this.hot) && same(down, this.down)) {
      return;
    }
    this.hot = hot;
    this.down = down;
    this.onHover?.(hot?.owner);
    this.tui.requestRender();
  }

  private readonly leave = () => this.update();

  reset() {
    this.pointer.leave(this.leave);
    this.begin();
  }

  handle(event: ButtonEvent): boolean {
    const { x, y, type, button } = event;
    if (type === "click" || type === "wheel") {
      return false;
    }
    const hit = this.targets.find((t) => y === t.y && x >= t.x && x < t.x + t.width);
    if (this.down && (type === "drag" || type === "release")) {
      const inside = same(this.down, hit);
      if (type === "drag") {
        this.pointer.hover(this.leave, inside);
        this.update(inside ? hit : undefined, this.down);
      } else {
        // Pi's synthesized click requires the exact press cell. Accept a release anywhere
        // on the same button, using the current frame's callback, once.
        this.pointer.leave(this.leave);
        if (inside && hit && (button === "left" || button === "none")) {
          hit.activate({ x: event.screenX ?? x, y: event.screenY ?? y });
        }
      }
      return true;
    }
    if (!hit || (type !== "move" && type !== "press")) {
      return false;
    }
    if (type === "press" && button !== "left") {
      return true;
    }
    this.pointer.hover(this.leave, true);
    this.update(hit, type === "press" ? hit : undefined);
    return true;
  }
}
