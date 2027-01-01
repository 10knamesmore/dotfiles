import {
  clamp,
  lowerBound,
  project,
  type Interval,
  type Timeline,
  type TimelineEvent,
  type TimelineState,
} from "./model.ts";

export const labelLeft = (x: number, width: number, cols: number) =>
  clamp(x - Math.floor(width / 2), 0, Math.max(0, cols - width));

function layout(model: Timeline, cols: number, span: Interval, start: number, end: number) {
  const lanes = new Map(
    model.tracks.map((t) => [
      t.id,
      {
        ends: [] as number[],
        labels: [] as { event: TimelineEvent; x: number; tier: number }[],
      },
    ]),
  );
  for (let i = start; i < end; i++) {
    const event = model.ordered[i];
    const x = project(event.position, span, cols);
    const left = labelLeft(x, event.width, cols);
    const { ends, labels } = lanes.get(event.track)!;
    let tier = ends.findIndex((end) => end + 1 < left);
    if (tier < 0) {
      tier = ends.length;
    }
    if (tier >= 2) {
      return undefined;
    }
    ends[tier] = left + Math.min(cols, event.width) - 1;
    labels.push({ event, x, tier });
  }
  return lanes;
}

/** Fit a readable page inside the brush, including when many events have the same timestamp. */
export function detailPage(model: Timeline, cols: number, selection: Interval, page?: TimelineState["page"]) {
  const events = model.ordered;
  const first = lowerBound(events, (e) => e.position < selection[0]);
  const past = lowerBound(events, (e) => e.position <= selection[1]);
  const complete = layout(model, cols, selection, first, past);
  if (complete) {
    return { span: selection, lanes: complete, start: first, end: past, first, past };
  }

  const anchor = clamp(page?.index ?? first, first, past - 1);
  const candidate = (count: number) => {
    const start = page?.backward ? anchor - count + 1 : anchor,
      end = start + count;
    const span: Interval = [events[start].position, events[end - 1].position];
    const lanes = layout(model, cols, span, start, end);
    return lanes && { span, lanes, start, end, first, past };
  };
  let best = candidate(1)!;
  let lo = 2,
    hi = page?.backward ? anchor - first + 1 : past - anchor;
  while (lo <= hi) {
    const count = Math.floor((lo + hi) / 2);
    const fit = candidate(count);
    if (fit) {
      best = fit;
      lo = count + 1;
    } else {
      hi = count - 1;
    }
  }
  // Keep simultaneous events together when they fit on a fresh page.
  const edge = page?.backward ? best.start : best.end - 1;
  const neighbor = page?.backward ? edge - 1 : edge + 1;
  if (events[neighbor]?.position === events[edge].position && best.span[0] !== best.span[1]) {
    let count = best.end - best.start;
    while (events[page?.backward ? best.end - count : best.start + count - 1].position === events[edge].position) {
      count--;
    }
    return candidate(count) ?? best;
  }
  return best;
}
export type DetailPage = ReturnType<typeof detailPage>;
