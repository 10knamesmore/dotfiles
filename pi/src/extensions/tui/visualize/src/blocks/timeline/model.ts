import { oneLine, textWidth } from "../../diagram/canvas.ts";
import type { El } from "../../lang/library.ts";

export type Interval = readonly [number, number];
export interface TimelineState {
  window?: Interval;
  selected?: string;
  page?: { index: number; backward?: boolean };
}

interface InputEvent {
  id: string;
  track: string;
  at: number;
  name: string;
  tags?: string[];
  meta?: string;
  summary?: string;
  group?: string;
  value?: number;
}
interface Input {
  axis: "time" | "sequence";
  view?: "overview" | "detail" | "both";
  overview?: {
    metric?: "count" | "sum";
    unit?: string;
    thresholds?: number[];
    categories?: { tag: string; color: string }[];
  };
  title?: string;
  tracks: { id: string; label: string }[];
  events: InputEvent[];
  links?: { from: string; to: string }[];
  ranges?: { label: string; from: number; to: number; track?: string }[];
}

export interface TimelineEvent extends InputEvent {
  position: number;
  lines: string[];
  width: number;
  category: number;
}
export interface TimelineRange {
  key: string;
  label: string;
  span: Interval;
  track?: string;
}
export interface Track {
  id: string;
  label: string;
  events: TimelineEvent[];
}

export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(x, hi));
export const project = (p: number, [lo, hi]: Interval, columns: number) =>
  hi === lo ? 0 : Math.round(((p - lo) / (hi - lo)) * (columns - 1));
export function lowerBound<T>(xs: readonly T[], before: (x: T) => boolean) {
  let lo = 0,
    hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before(xs[mid])) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function prepare(input: Input) {
  const values = [
    ...new Set([...input.events.map((e) => e.at), ...(input.ranges ?? []).flatMap((r) => [r.from, r.to])]),
  ].sort((a, b) => a - b);
  const rank = new Map(values.map((n, i) => [n, i]));
  const position = (at: number) => (input.axis === "time" ? at : rank.get(at)!);
  const positions = values.map(position);
  const domain: Interval = [positions[0], positions.at(-1)!];
  const tracks: Track[] = input.tracks.map((t) => ({ ...t, label: oneLine(t.label), events: [] }));
  const byTrack = new Map(tracks.map((t) => [t.id, t]));
  const byId = new Map<string, TimelineEvent>();
  const metric = input.overview?.metric ?? "count";
  const categories = input.overview?.categories ?? [];
  const overview = {
    metric,
    unit: oneLine(input.overview?.unit ?? (metric === "count" ? "个事件" : "")),
    thresholds: input.overview?.thresholds ?? [2, 4, 8],
    categories,
  };
  const priority = new Map(categories.map(({ tag }, i) => [tag, i]));
  for (const event of input.events) {
    const lines = [event.name, [...(event.tags ?? []), event.meta].filter(Boolean).join(" · "), event.summary ?? ""]
      .map(oneLine)
      .filter(Boolean);
    const width = Math.max(1, ...lines.map(textWidth));
    const category = (event.tags ?? []).reduce(
      (best, tag) => Math.min(best, priority.get(tag) ?? best),
      categories.length,
    );
    const entry = { ...event, position: position(event.at), lines, width, category };
    byTrack.get(event.track)!.events.push(entry);
    byId.set(event.id, entry);
  }
  for (const track of tracks) {
    track.events.sort((a, b) => a.position - b.position);
  }
  const ranges: TimelineRange[] = (input.ranges ?? []).map((r) => ({
    key: JSON.stringify([r.track, r.from, r.to, r.label]),
    label: oneLine(r.label),
    span: [position(r.from), position(r.to)],
    track: r.track,
  }));
  const links = (input.links ?? []).map((l) => ({ from: byId.get(l.from)!, to: byId.get(l.to)! }));
  const ordered = [...byId.values()].sort((a, b) => a.position - b.position);
  const format = (p: number) => {
    if (input.axis === "sequence") {
      return String(values[clamp(Math.round(p), 0, values.length - 1)]);
    }
    return new Date(p)
      .toISOString()
      .replace("T", " ")
      .replace(/(\.000)?Z$/, "Z");
  };
  const day =
    input.axis === "time" && format(domain[0]).split(" ")[0] === format(domain[1]).split(" ")[0]
      ? format(domain[0]).split(" ")[0]
      : undefined;
  const wholeMinutes = day && positions.every((p) => p % 60000 === 0);
  const tick = day
    ? (p: number) =>
        format(p)
          .split(" ")[1]
          .slice(0, wholeMinutes && p % 60000 === 0 ? 5 : -1)
    : format;
  return {
    tracks,
    ranges,
    links,
    positions,
    domain,
    format,
    tick,
    day,
    byId,
    ordered,
    overview,
    view: input.view,
    title: input.title,
  };
}

export type Timeline = ReturnType<typeof prepare>;
export function selectedEvents(model: Timeline, key?: string): (e: TimelineEvent) => boolean {
  const event = key?.startsWith("e:") ? model.byId.get(key.slice(2)) : undefined;
  const range = model.ranges.find((r) => r.key === key);
  if (range) {
    return (e) =>
      (!range.track || range.track === e.track) && range.span[0] <= e.position && e.position <= range.span[1];
  }
  return (e) => event !== undefined && (event === e || (event.group !== undefined && e.group === event.group));
}
const models = new WeakMap<El, Timeline>();
export function timelineModel(el: El): Timeline {
  let result = models.get(el);
  if (!result) {
    result = prepare(el.props as Input);
    models.set(el, result);
  }
  return result;
}
