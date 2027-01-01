import { inlineComponents, LIMITS, LIB, sceneParents, TARGET_HELP, tipTargets, type T, type El } from "./library.ts";
import { markdownImages } from "./md.ts";
import { isColor } from "./colors.ts";
import { ERROR_ELEMENT, errorElement } from "./diagnostic.ts";

export function validateTree(root: El, imageError?: (src: string) => string | undefined): El {
  const where = (line: number) => (line ? `line ${line}: ` : "");
  let pictures = 0,
    choices = 0;
  let elements = 0;
  type Expected = "child" | { comp: readonly string[]; parent: string };
  type Colors = { names: Map<string, string>; palette?: string[] };
  function drawable(el: El, expected: Expected, depth: number, colors: Colors): El {
    const previousPictures = pictures;
    const previousChoices = choices;
    try {
      visit(el, expected, depth, colors);
      return el;
    } catch (error) {
      pictures = previousPictures;
      choices = previousChoices;
      return errorElement([...(el.diagnostics ?? []), String(error)].join("\n"), el);
    }
  }
  function visit(el: El, expected: Expected, depth: number, colors: Colors) {
    if (++elements > LIMITS.elements) {
      throw Error(`The widget exceeds ${LIMITS.elements} elements.`);
    }
    if (depth > LIMITS.depth) {
      throw Error("Component tree exceeds the nesting limit.");
    }
    if (el.type === ERROR_ELEMENT) {
      return;
    }
    const spec = LIB.get(el?.type);
    if (!spec || (expected === "child" ? spec.helper : !expected.comp.includes(el.type))) {
      throw Error(
        `Unexpected <${el?.type}>; expected ${expected === "child" ? "a layout or display component" : expected.comp.join(" or ")}.`,
      );
    }
    function check(t: T, value: any, prop: string, max: number = LIMITS.string): any {
      const bad = (want: string): never => {
        throw Error(`${where(el.line)}${el.type}.${prop}: expected ${want}`);
      };
      if (t === "colors") {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          bad("a color dictionary");
        }
        const names = new Map(colors.names);
        for (const [name, val] of Object.entries(value)) {
          names.set(name, check("color", val, prop));
        }
        colors = { ...colors, names };
        return value;
      }
      if (t === "color") {
        const resolved = colors.names.get(value) ?? value;
        if (!isColor(resolved)) {
          bad(`a Theme color, supported Pi color or hex color; got ${JSON.stringify(value)}`);
        }
        return resolved;
      }
      if (t === "inline") {
        if (!Array.isArray(value)) {
          return check("string", value, prop, max);
        }
        el.spans = check({ arr: { comp: inlineComponents } }, value, prop);
        return check("string", el.spans!.map((s) => s.props.text).join(""), prop, max);
      }
      if (t === "child") {
        const slot = sceneParents[value.type]?.includes(el.type) ? { comp: [value.type], parent: el.type } : t;
        return drawable(value, slot, depth + 1, colors);
      }
      if (typeof t === "object") {
        if ("callback" in t) {
          if (!Number.isSafeInteger(value) || value < 0) {
            bad("a function");
          }
          return value;
        }
        if ("comp" in t) {
          return drawable(value, { ...t, parent: el.type }, depth + 1, colors);
        }
        if ("enum" in t) {
          if (!t.enum.includes(value)) {
            bad(t.enum.join(" | "));
          }
          return value;
        }
        if ("fields" in t) {
          if (value === null || typeof value !== "object" || Array.isArray(value)) {
            bad("an object");
          }
          const record: Record<string, unknown> = {};
          for (const field of t.fields) {
            if (value[field.name] == null && field.opt) {
              continue;
            }
            record[field.name] = check(field.t, value[field.name], `${prop}.${field.name}`, field.max);
          }
          return record;
        }
        if (!Array.isArray(value) || value.length < (t.min ?? 0) || value.length > (t.max ?? LIMITS.elements)) {
          bad(`an array of ${t.min ?? 0}–${t.max ?? LIMITS.elements} items`);
        }
        const items = value.map((item: unknown, i: number) => check(t.arr, item, `${prop}[${i}]`));
        if (typeof t.arr !== "object" || !("comp" in t.arr)) {
          return items;
        }
        const helpers = items.filter((item: El) => {
          if (item.type === ERROR_ELEMENT && el.type !== "Row") {
            (el.diagnostics ??= []).push(item.props.message);
            return false;
          }
          if (item.diagnostics) {
            (el.diagnostics ??= []).push(...item.diagnostics);
          }
          return true;
        });
        if (helpers.length < (t.min ?? 0)) {
          bad(`at least ${t.min} valid item(s)`);
        }
        return helpers;
      }
      if (t === "cell" ? !["string", "number"].includes(typeof value) : typeof value !== t) {
        bad(t);
      }
      if (
        typeof value === "string" &&
        (value.length > (t === "cell" ? LIMITS.cell : max) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value))
      ) {
        bad(`text without terminal controls, at most ${t === "cell" ? LIMITS.cell : max} characters`);
      }
      return value;
    }
    for (const param of spec.params) {
      const value = el.props[param.name];
      const prop = spec.children === param.name ? "children" : param.name;
      if (value != null) {
        el.props[param.name] = check(param.t, value, prop, param.max);
      } else if (!param.opt) {
        throw Error(`${where(el.line)}${el.type} requires ${prop}.`);
      }
      if (el.type === "Theme" && param.name === "palette" && value != null) {
        colors = { ...colors, palette: el.props.palette };
      }
    }
    const errors: string[] = [];
    if (el.type === "Canvas") {
      el.colorNames = colors.names;
    }
    if (colors.palette && el.type.endsWith("Chart")) {
      el.palette = colors.palette;
    }
    if (el.type === "FileLink" && expected !== "child") {
      const { target, text } = el.props;
      if (expected.parent === "Row" || expected.parent === "Text") {
        if (target != null || !text?.trim()) {
          errors.push(`${where(el.line)}FileLink: use label text without target in ${expected.parent}`);
        }
      } else if (!target || text != null) {
        errors.push(`${where(el.line)}FileLink: use target without children in ${expected.parent}.links`);
      }
    }
    crossCheck(el, errors);
    if (errors.length) {
      throw Error(errors.slice(0, LIMITS.errors).join("\n"));
    }
  }
  const checkTips = (el: El) => {
    const tipsList = (el.props.tooltips ?? []) as El[];
    if (!tipsList.length) {
      return;
    }
    const valid = tipTargets(el);
    const seenTargets = new Set<string>();
    el.props.tooltips = tipsList.filter((t) => {
      const errors: string[] = [];
      const err = (line: number, m: string) => errors.push(`${where(line)}${el.type}: ${m}`);
      const pr = t.props;
      const target = String(pr.target ?? "");
      if (!valid.includes(target)) {
        const shown = valid.slice(0, 14).join(", ") + (valid.length > 14 ? ", ..." : "");
        err(
          t.line,
          `Tooltip target "${target}" matches nothing here. ${TARGET_HELP[el.type] ?? ""} Valid targets: ${shown || "(none)"}`.replace(
            "  ",
            " ",
          ),
        );
      }
      if (seenTargets.has(target)) {
        err(t.line, `two Tooltips aim at "${target}"; use one`);
      }
      if (typeof pr.hint === "string" && pr.hint.length > 140) {
        err(t.line, `Tooltip hint is ${pr.hint.length} characters; keep it to 140 or move the rest into detail`);
      }
      if (typeof pr.detail === "string" && pr.detail.length > 800) {
        err(t.line, `Tooltip detail is ${pr.detail.length} characters; keep it to 800`);
      }
      if (typeof pr.code === "string" && pr.code.split("\n").length > 40) {
        err(t.line, "Tooltip code has more than 40 lines");
      }
      if (typeof pr.link === "string" && !/^https?:\/\//i.test(pr.link)) {
        err(t.line, "Tooltip link must start with http:// or https://");
      }
      if (seenTargets.size >= 12) {
        err(t.line, "a component allows at most 12 tooltips");
      }
      if (errors.length) {
        (el.diagnostics ??= []).push(...errors);
        return false;
      }
      seenTargets.add(target);
      return true;
    });
  };

  const crossCheck = (el: El, errors: string[]) => {
    const pr = el.props;
    const err = (m: string) => errors.push(`${where(el.line)}${el.type}: ${m}`);
    checkTips(el);
    // pictures: an Image, or lines of `![alt](path)` in a Markdown or an FAQ answer
    let sources: { src: string; index: number }[] = [];
    if (el.type === "Image") {
      sources = [{ src: pr.src, index: 0 }];
    } else if (el.type === "Markdown" || el.type === "FaqItem") {
      sources = markdownImages(el.type === "Markdown" ? pr.text : pr.answer);
    }
    for (const { src, index } of sources) {
      const reason =
        pictures >= LIMITS.images ? `a widget allows at most ${LIMITS.images} pictures` : imageError?.(src);
      if (!reason) {
        pictures++;
        continue;
      }
      const message = `${src.startsWith("data:") ? "inline image" : src}: ${reason}`;
      if (el.type === "Image") {
        err(message);
      } else {
        (el.imageErrors ??= {})[index] = `${where(el.line)}${el.type}: ${message}`;
      }
    }
    const dupes = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
    if ((el.type === "Dag" || el.type === "SequenceDiagram") && pr.links?.length) {
      const ids = tipTargets(el);
      const ambiguous = new Set(dupes(ids));
      const duplicates = new Set(dupes(pr.links.map((link: El) => link.props.target)));
      for (const id of duplicates) {
        (el.diagnostics ??= []).push(`${el.type}: use only one FileLink for "${id}"`);
      }
      pr.links = pr.links.filter(({ props: { target }, line }: El) => {
        if (duplicates.has(target)) {
          return false;
        }
        if (ids.includes(target) && !ambiguous.has(target)) {
          return true;
        }
        const reason = ambiguous.has(target) ? "matches multiple elements" : "matches nothing";
        (el.diagnostics ??= []).push(
          `${where(line)}${el.type}: FileLink target "${target}" ${reason}. ${TARGET_HELP[el.type]}`,
        );
        return false;
      });
    }
    switch (el.type) {
      case "Viewport": {
        if (pr.height != null && (!Number.isInteger(pr.height) || pr.height < 4 || pr.height > 200)) {
          err("height must be 4–200 rows");
        }
        if (pr.initialZoom != null && !(pr.initialZoom >= 0.05 && pr.initialZoom <= 8)) {
          err("initialZoom must be between 0.05 and 8");
        }
        const ids = new Set<string>();
        const visitScene = (node: El) => {
          if (node.type === "Frame") {
            if (ids.has(node.props.id)) {
              err(`duplicate Frame id "${node.props.id}"`);
            }
            ids.add(node.props.id);
          }
          if (sceneParents[node.type] || node.type === "Frame") {
            for (const child of node.props.children) {
              visitScene(child);
            }
          }
        };
        visitScene(pr.children[0]);
        break;
      }
      case "Scene": {
        const frames = (pr.children as El[]).map((frame) => frame.props);
        for (const [i, a] of frames.entries()) {
          for (const b of frames.slice(i + 1)) {
            if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
              err(`overlapping Frames "${a.id}" and "${b.id}"`);
            }
          }
        }
        break;
      }
      case "Frame":
      case "Level": {
        const kids: El[] = pr.children;
        if (kids.length > 1 && kids.some((k) => k.type === "Scene")) {
          err("a Scene must be the only child");
        }
        if (el.type === "Frame") {
          if (!pr.id.trim()) {
            err("Frame needs a non-empty id");
          }
          if (![pr.x, pr.y, pr.w, pr.h, pr.x + pr.w, pr.y + pr.h].every(Number.isSafeInteger) || pr.w < 1 || pr.h < 1) {
            err("expected integer coordinates and positive integer dimensions");
          }
          if (kids.some((k) => k.type === "Level") && !kids.every((k) => k.type === "Level")) {
            err("choose either Level elements or ordinary content");
          }
        } else if (![pr.minWidth ?? 0, pr.minHeight ?? 0].every((n) => Number.isSafeInteger(n) && n >= 0)) {
          err("minWidth and minHeight must be nonnegative integers");
        }
        break;
      }
      case "TextArea":
      case "TextInput": {
        const max = pr.maxLength ?? LIMITS.input;
        if (!Number.isInteger(max) || max < 1 || max > LIMITS.input) {
          err(`maxLength must be 1–${LIMITS.input}`);
        }
        if (pr.value.length > max) {
          err("value exceeds maxLength");
        }
        if (el.type === "TextInput" && /[\r\n]/.test(pr.value)) {
          err("use TextArea for multiline text");
        }
        if (pr.rows != null && (!Number.isInteger(pr.rows) || pr.rows < 1 || pr.rows > 20)) {
          err("rows must be 1–20");
        }
        break;
      }
      case "Timeline": {
        const tracks = new Set<string>(),
          events = new Set<string>();
        const { metric, thresholds, categories = [] } = pr.overview ?? {};
        if (thresholds?.some((n: number, i: number) => !Number.isFinite(n) || n <= (i ? thresholds[i - 1] : 0))) {
          err("overview.thresholds must contain three strictly increasing positive numbers");
        }
        const tags = new Set<string>();
        for (const { tag } of categories) {
          if (!tag.trim() || tags.has(tag)) {
            err(`empty or duplicate overview category tag "${tag}"`);
          }
          tags.add(tag);
        }
        for (const { id } of pr.tracks) {
          if (!id || tracks.has(id)) {
            err(`empty or duplicate track id "${id}"`);
          }
          tracks.add(id);
        }
        const position = (n: number) =>
          Number.isFinite(n) && (pr.axis !== "time" || (Number.isSafeInteger(n) && Math.abs(n) <= 8.64e15));
        for (const { id, track, at, value } of pr.events) {
          if (!id || events.has(id)) {
            err(`empty or duplicate event id "${id}"`);
          }
          events.add(id);
          if (!tracks.has(track)) {
            err(`event "${id}" refers to unknown track "${track}"`);
          }
          if (!position(at)) {
            err(`invalid ${pr.axis} position for event "${id}"`);
          }
          if ((metric === "sum" || value !== undefined) && (!Number.isFinite(value) || value < 0)) {
            err(`event "${id}" needs a finite, non-negative value`);
          }
        }
        for (const { from, to } of pr.links ?? []) {
          if (!events.has(from) || !events.has(to)) {
            err(`unknown endpoint in link "${from}" → "${to}"`);
          }
        }
        for (const { label, track, from, to } of pr.ranges ?? []) {
          if (track !== undefined && !tracks.has(track)) {
            err(`range "${label}" refers to unknown track "${track}"`);
          }
          if (!position(from) || !position(to) || from > to) {
            err(`invalid interval for range "${label}"`);
          }
        }
        break;
      }
      case "RadioGroup": {
        if (new Set(pr.options).size !== pr.options.length) {
          err("options must be unique");
        }
        if (!pr.options.includes(pr.value)) {
          err("value must be one of the options");
        }
        break;
      }
      case "NumberStepper":
      case "Slider": {
        const { min = 0, max = 100, step = 1, value } = pr;
        if (!(min < max && step > 0)) {
          err("expected min < max and a positive step");
        }
        if (value < min || value > max) {
          err("value must be between min and max");
        }
        break;
      }
      case "Button": {
        if ([pr.onClick, pr.send, pr.copy, pr.copyUrl].filter((v) => v != null).length > 1) {
          err("choose one of onClick, send, copy or copyUrl");
        }
        break;
      }
      case "Table": {
        if (Array.isArray(pr.columns) && Array.isArray(pr.rows)) {
          pr.rows.forEach((r: any[], i: number) => {
            if (r.length !== pr.columns.length) {
              err(`row ${i + 1} has ${r.length} cells but there are ${pr.columns.length} columns`);
            }
          });
        }
        break;
      }
      case "BarChart":
      case "PieChart": {
        if (Array.isArray(pr.labels) && Array.isArray(pr.values) && pr.labels.length !== pr.values.length) {
          err(`labels (${pr.labels.length}) and values (${pr.values.length}) must be the same length`);
        }
        if (el.type === "PieChart" && Array.isArray(pr.values)) {
          if (pr.values.length > 8) {
            err("use at most 8 slices");
          }
          if (pr.values.some((v: number) => v < 0)) {
            err("values must not be negative");
          }
        }
        break;
      }
      case "LineChart":
      case "AreaChart":
      case "RadarChart": {
        if (Array.isArray(pr.labels) && Array.isArray(pr.series)) {
          for (const s of pr.series as El[]) {
            if (s?.props?.values && s.props.values.length !== pr.labels.length) {
              err(
                `series "${s.props.category}" has ${s.props.values.length} values but there are ${pr.labels.length} labels`,
              );
            }
          }
        }
        break;
      }
      case "FileLink": {
        if (!pr.path.trim() || /[\r\n\t]/.test(pr.path)) {
          err("path must be a non-empty file path on one line");
        }
        if (pr.line != null && (!Number.isInteger(pr.line) || pr.line < 1 || pr.line > 0xffff_ffff)) {
          err("line must be an integer from 1 to 4294967295");
        }
        break;
      }
      case "Dag": {
        const ids: string[] = (pr.nodes ?? []).map((n: El) => n.props.id);
        for (const d of dupes(ids)) {
          err(`duplicate node id "${d}"`);
        }
        for (const ed of pr.edges ?? []) {
          if (ed.length !== 2) {
            err(`an edge must be [fromId, toId], got ${ed.length} item(s)`);
          } else {
            for (const id of ed) {
              if (!ids.includes(id)) {
                err(
                  `edge refers to "${id}", which is not a DagNode id. Use the id strings, not variable names. Ids: ${ids.join(", ")}`,
                );
              }
            }
          }
        }
        break;
      }
      case "Erd": {
        const names: string[] = (pr.entities ?? []).map((n: El) => n.props.name);
        for (const d of dupes(names)) {
          err(`duplicate entity "${d}"`);
        }
        for (const r of (pr.relations ?? []) as El[]) {
          for (const k of ["from", "to"]) {
            if (r.props[k] && !names.includes(r.props[k])) {
              err(`relation ${k} "${r.props[k]}" is not an Entity name. Names: ${names.join(", ")}`);
            }
          }
        }
        break;
      }
      case "Choice": {
        if (++choices > LIMITS.choices) {
          err(
            `this is Choice ${LIMITS.choices + 1}: a widget has at most ${LIMITS.choices} Choices. Ask fewer questions, or split them into several widgets`,
          );
        }
        // empty once control, invisible and blank characters are gone: it would draw as nothing and be sent as nothing
        const blank = (v: unknown) => String(v ?? "").replace(/[\p{Cc}\p{Cf}\s]/gu, "") === "";
        if (blank(pr.question)) {
          err("the question is empty. Write the question the user answers");
        }
        ((pr.options ?? []) as string[]).forEach((o, i) => {
          if (blank(o)) {
            err(`option ${i + 1} is empty. Give every option some text`);
          } else if (o.length > LIMITS.option) {
            err(`option ${i + 1} is ${o.length} characters; the limit is ${LIMITS.option}. Shorten it`);
          }
        });
        break;
      }
      case "CodeBlock": {
        if (typeof pr.code === "string" && pr.code.split("\n").length > LIMITS.codeLines) {
          err(`the code has more than ${LIMITS.codeLines} lines; show the part that matters`);
        }
        break;
      }
      case "InfraMap": {
        const ids: string[] = (pr.zones ?? []).flatMap((z: El) => (z.props.nodes ?? []).map((n: El) => n.props.id));
        if (ids.length > LIMITS.infraNodes) {
          err(
            `${ids.length} nodes in total; the limit is ${LIMITS.infraNodes}. Draw the parts that matter, or split it into several maps`,
          );
        }
        for (const d of dupes(ids)) {
          err(`node id "${d}" is used twice (ids are unique across the whole map)`);
        }
        for (const l of (pr.links ?? []) as El[]) {
          for (const k of ["from", "to"]) {
            if (l.props[k] && !ids.includes(l.props[k])) {
              err(`link ${k} "${l.props[k]}" is not an InfraNode id. Ids: ${ids.join(", ")}`);
            }
          }
        }
        break;
      }
      case "GeoMap": {
        const labels: string[] = (pr.points ?? []).map((n: El) => n.props.label);
        for (const d of dupes(labels)) {
          err(`duplicate point label "${d}"`);
        }
        for (const l of pr.links ?? []) {
          for (const x of l) {
            if (!labels.includes(x)) {
              err(`link refers to "${x}", which is not a GeoPoint label. Labels: ${labels.join(", ")}`);
            }
          }
        }
        for (const pt of (pr.points ?? []) as El[]) {
          if (pt.props.lat < -90 || pt.props.lat > 90) {
            err(`latitude of "${pt.props.label}" must be between -90 and 90`);
          }
          if (pt.props.lon < -180 || pt.props.lon > 180) {
            err(`longitude of "${pt.props.label}" must be between -180 and 180`);
          }
        }
        break;
      }
      case "SequenceDiagram": {
        const ids: string[] = (pr.participants ?? []).map((n: El) => n.props.id);
        for (const d of dupes(ids)) {
          err(`duplicate participant id "${d}"`);
        }
        const walk = (steps: El[] = []) => {
          for (const s of steps ?? []) {
            if (s.type === "SeqMessage") {
              for (const k of ["from", "to"]) {
                if (!ids.includes(s.props[k])) {
                  err(`message ${k} "${s.props[k]}" is not a SeqParticipant id. Ids: ${ids.join(", ")}`);
                }
              }
            } else if (s.type === "SeqNote") {
              for (const k of ["over", "to"]) {
                if (s.props[k] && !ids.includes(s.props[k])) {
                  err(`note ${k} "${s.props[k]}" is not a SeqParticipant id. Ids: ${ids.join(", ")}`);
                }
              }
            } else if (s.type === "SeqGroup") {
              walk(s.props.steps);
              walk(s.props.elseSteps);
            }
          }
        };
        walk(pr.steps);
        break;
      }
    }
  };
  return drawable(root, "child", 0, { names: new Map() });
}
