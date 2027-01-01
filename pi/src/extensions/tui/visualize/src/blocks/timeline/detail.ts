import { Canvas, textWidth, truncateText } from "../../diagram/canvas.ts";
import { wireGlyphs } from "../../diagram/wires.ts";
import type { Block, Target } from "../types.ts";
import { shiftTargets, wrapText } from "../util.ts";
import { clamp, project, selectedEvents, type Timeline, type TimelineState } from "./model.ts";
import { labelLeft, type DetailPage } from "./page.ts";
import { rangeBands } from "./ranges.ts";

export function detail(
  model: Timeline,
  state: TimelineState,
  path: string,
  width: number,
  gutter: number,
  page: DetailPage,
): Block {
  const cols = width - gutter;
  const window = page.span;
  const targets: Target[] = [];
  const selected = selectedEvents(model, state.selected);
  const x = (p: number) => gutter + project(clamp(p, ...window), window, cols);
  const indexOf = new Map(model.tracks.map((t, i) => [t.id, i]));
  const gapEnds = model.tracks.map(() => [] as number[]);
  const visible = new Set(model.ordered.slice(page.start, page.end));
  const drawn = new Set<string>();
  const links = model.links
    .filter(({ from, to }) => {
      if (!visible.has(from) && !visible.has(to)) {
        return false;
      }
      if ([from, to].some((e) => !visible.has(e) && e.position >= window[0] && e.position <= window[1])) {
        return false;
      }
      const key = JSON.stringify([from.track, x(from.position), to.track, x(to.position)]);
      if (drawn.has(key)) {
        return false;
      }
      drawn.add(key);
      return true;
    })
    .map(({ from, to }) => ({
      from,
      to,
      left: Math.min(x(from.position), x(to.position)),
      right: Math.max(x(from.position), x(to.position)),
    }))
    .sort((a, b) => a.left - b.left)
    .map((link) => {
      const gap = Math.min(indexOf.get(link.from.track)!, indexOf.get(link.to.track)!);
      const ends = gapEnds[gap];
      let row = ends.findIndex((end) => end + 1 < link.left);
      if (row < 0) {
        row = ends.length;
      }
      ends[row] = link.right;
      return { ...link, gap, row };
    });

  let height = 0;
  const lanes = model.tracks.map((track, index) => {
    const above = index < Math.floor(model.tracks.length / 2);
    const bands = rangeBands(
      model.ranges.filter((r) => r.track === track.id),
      window,
      width,
      gutter,
      path,
      state,
    );
    const heights: number[] = [];
    const labels = page.lanes.get(track.id)!.labels.map(({ event, x, tier }) => {
      const lines = event.lines.flatMap((s, i) => {
        const rows = event.width > cols ? wrapText(s, cols).map((row) => row.map((c) => c.ch).join("")) : [s];
        if (above) {
          rows.reverse();
        }
        return rows.map((text) => ({ text, role: i === 0 ? "text.heading" : "text.muted" }));
      });
      heights[tier] = Math.max(heights[tier] ?? 0, lines.length);
      return { event, x: gutter + x, tier, lines };
    });
    const offsets: number[] = [];
    let labelHeight = 0;
    for (const h of heights) {
      offsets.push(labelHeight);
      labelHeight += h;
    }
    const rail = height + (above ? bands.rows.length + labelHeight : 0);
    const bandY = above ? height : rail + 1 + labelHeight;
    height += 1 + bands.rows.length + labelHeight;
    const gapY = height;
    height += gapEnds[index].length;
    return { track, rail, bands, bandY, labels, offsets, above, gapY };
  });
  const global = rangeBands(
    model.ranges.filter((r) => r.track === undefined),
    window,
    width,
    gutter,
    path,
    state,
  );
  const canvas = new Canvas(width, height);
  const wires = new Uint8Array(width * height);
  function horizontal(a: number, b: number, y: number) {
    for (let i = Math.min(a, b); i < Math.max(a, b); i++) {
      wires[y * width + i] |= 2;
      wires[y * width + i + 1] |= 8;
    }
  }
  function vertical(x: number, a: number, b: number) {
    for (let i = Math.min(a, b); i < Math.max(a, b); i++) {
      wires[i * width + x] |= 4;
      wires[(i + 1) * width + x] |= 1;
    }
  }
  for (const { track, rail, labels, offsets, above, bands, bandY } of lanes) {
    canvas.text(0, rail, truncateText(track.label, gutter - 1), "text.heading");
    const first = track.events[0],
      last = track.events.at(-1);
    if (first && last && last.position >= window[0] && first.position <= window[1]) {
      horizontal(x(first.position), x(last.position), rail);
    }
    for (const l of labels) {
      const dir = above ? -1 : 1;
      const y = rail + dir * (1 + offsets[l.tier]);
      const id = `e:${l.event.id}`,
        lit = selected(l.event);
      const target: Target = {
        id: `${path}:event:${JSON.stringify(l.event.id)}`,
        kind: "timeline",
        label: `${model.format(l.event.position)} · ${l.event.name}`,
        rect: { x: l.x, y: rail, h: 1, w: 1 },
        timeline: {
          click() {
            state.selected = state.selected === id ? undefined : id;
          },
        },
      };
      targets.push(target);
      if (l.tier > 0) {
        vertical(l.x, rail, y - dir);
      }
      if (lit || canvas.getCh(l.x, rail) !== "●") {
        canvas.text(l.x, rail, lit ? "●" : "○", lit ? "mark" : "color.text");
      }
      l.lines.forEach(({ text, role }, i) => {
        const row = y + dir * i;
        const w = textWidth(text),
          left = gutter + labelLeft(l.x - gutter, w, cols);
        canvas.text(left, row, text, lit ? "mark" : role);
        targets.push({ ...target, id: `${target.id}:line:${i}`, rect: { x: left, y: row, w, h: 1 } });
      });
    }
    bands.rows.forEach((row, i) =>
      row.forEach((c, j) => {
        if (c.ch !== " " || c.role) {
          canvas.set(j, bandY + i, c.ch, c.role);
        }
      }),
    );
    targets.push(...shiftTargets(bands.targets, 0, bandY));
  }
  function leg(col: number, rail: number, gap: number) {
    const clear = (col: number) => {
      for (let row = Math.min(rail, gap) + 1; row < Math.max(rail, gap); row++) {
        if (!canvas.isBlank(col, row)) {
          return false;
        }
      }
      return true;
    };
    let via = col;
    if (!clear(col)) {
      for (let d = 1; d < width; d++) {
        if (col - d >= gutter - 1 && clear(col - d)) {
          via = col - d;
          break;
        }
        if (col + d < width && clear(col + d)) {
          via = col + d;
          break;
        }
      }
    }
    horizontal(col, via, rail);
    vertical(via, rail, gap);
    return via;
  }
  for (const { from, to, gap, row } of links) {
    const y = lanes[gap].gapY + row;
    const [a, b] = [from, to].map((e) => {
      const col = x(e.position);
      if (e.position >= window[0] && e.position <= window[1]) {
        return leg(col, lanes[indexOf.get(e.track)!].rail, y);
      }
      canvas.text(col, y, e.position < window[0] ? "‹" : "›", "wire");
      return col;
    });
    horizontal(a, b, y);
  }
  wires.forEach((bits, k) => {
    const col = k % width,
      row = Math.floor(k / width);
    if (bits && canvas.isBlank(col, row)) {
      canvas.set(col, row, wireGlyphs[bits], "wire");
    }
  });
  return {
    w: width,
    rows: [...canvas.rows(), ...global.rows],
    targets: [...targets, ...shiftTargets(global.targets, 0, height)],
  };
}
