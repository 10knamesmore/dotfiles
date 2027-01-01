import type { ScrollView } from "@earendil-works/pi-tui";
import type { Point } from "./motion.ts";

interface Animation {
  from: number;
  to: number;
  cursor: Point;
  start: number;
  duration: number;
  follow: boolean;
  height: number;
  drawn: number;
}

/** Motions accumulate against the destination. Only the viewport and the painted cursor interpolate. */
export class SmoothScroll {
  private animation?: Animation;
  private timer?: NodeJS.Timeout;
  private last = -Infinity;

  constructor(private readonly view: ScrollView) {}

  get top() {
    return this.animation?.to ?? this.view.scrollTop;
  }

  get moving() {
    return !!this.animation;
  }

  get max() {
    // Pi updates the viewport before Vim receives the new transcript lines.
    return Math.max(0, this.view["contentHeight"] - this.view.viewportHeight);
  }

  get atEnd() {
    return this.view.scrollTop === this.max;
  }

  cursor(target: Point): Point {
    const a = this.animation;
    if (!a) {
      return target;
    }
    const t = (a.drawn - a.from) / (a.to - a.from);
    return {
      row: Math.round(a.cursor.row + (target.row - a.cursor.row) * t),
      col: Math.round(a.cursor.col + (target.col - a.cursor.col) * t),
    };
  }

  to(top: number, cursor: Point) {
    const from = this.view.scrollTop;
    const max = this.max;
    const to = Math.max(0, Math.min(max, top));
    if (this.animation?.to === to) {
      return;
    }
    this.cancel();
    const distance = Math.abs(to - from);
    if (distance <= 1) {
      this.view.scrollTo(to);
      return;
    }
    const start = performance.now();
    const repeat = start - this.last <= 100;
    this.last = start;
    const duration = repeat ? Math.min(50, distance * 5) : Math.min(200, distance * 10);
    // Leave the bottom before the next output frame can move the starting row.
    const drawn = from === max ? from - 1 : from;
    if (drawn !== from) {
      this.view.scrollTo(drawn);
    }
    this.animation = { from, to, cursor, start, duration, follow: to === max, height: this.view.viewportHeight, drawn };
    this.timer = setInterval(() => this.tick(), 10).unref();
  }

  /** Leave wheel, scrollbar drag and external layout changes in control of the viewport. */
  sync() {
    const a = this.animation;
    if (a && (this.view.scrollTop !== a.drawn || this.view.viewportHeight !== a.height || this.view.isFollowingEnd)) {
      this.cancel();
    }
  }

  private tick() {
    this.sync();
    const a = this.animation;
    if (!a) {
      return;
    }
    const t = (performance.now() - a.start) / a.duration;
    const row = a.from + Math.sign(a.to - a.from) * Math.ceil(Math.abs(a.to - a.from) * t);
    if (t >= 1 || row === a.to || a.to > this.max) {
      return this.finish();
    }
    a.drawn = row;
    this.view.scrollTo(row);
  }

  finish() {
    const a = this.animation;
    this.cancel();
    if (!a) {
      return;
    }
    if (a.follow) {
      this.view.scrollToEnd();
    } else {
      this.view.scrollTo(a.to);
    }
  }

  cancel() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.animation = undefined;
  }
}
