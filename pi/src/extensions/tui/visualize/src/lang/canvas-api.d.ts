interface CanvasPoint {
  x: number;
  y: number;
}

interface CanvasDrag {
  id: string;
  start: CanvasPoint;
  current: CanvasPoint;
  phase: "start" | "move" | "end" | "cancel";
}

interface CanvasContext {
  readonly width: number;
  readonly height: number;
  measure(text: string): number;
  set(x: number, y: number, char: string, color?: string): void;
  text(x: number, y: number, text: string, color?: string): void;
  line(x1: number, y1: number, x2: number, y2: number, char: string, color?: string): void;
  rect(x: number, y: number, w: number, h: number, color?: string): void;
  fillRect(x: number, y: number, w: number, h: number, char: string, color?: string): void;
  region(id: string, rect: { x: number; y: number; w: number; h: number; hint?: string }): void;
  readonly dots: DotContext;
}

interface DotContext {
  readonly width: number;
  readonly height: number;
  set(x: number, y: number, color?: string): void;
  line(x1: number, y1: number, x2: number, y2: number, color?: string): void;
  rect(x: number, y: number, w: number, h: number, color?: string): void;
  fillRect(x: number, y: number, w: number, h: number, color?: string): void;
  circle(cx: number, cy: number, radius: number, color?: string): void;
}
