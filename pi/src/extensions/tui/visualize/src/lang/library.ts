export type T =
  | "string"
  | "number"
  | "boolean"
  | "callback"
  | "cell"
  | "child"
  | { enum: readonly string[] }
  | { arr: T; min?: number; max?: number }
  | { comp: readonly string[] };

export interface Param {
  name: string;
  t: T;
  opt?: boolean;
  /** most characters in this string argument (the default is LIMITS.string) */
  max?: number;
}
export interface CompSpec {
  name: string;
  params: Param[];
  /** Layout prop populated by JSX children. */
  children?: string;
  desc: string;
  /** only valid inside a parent (its own argument slot) */
  helper?: boolean;
}

export const LIMITS = {
  /** characters of JSX in one reply block */
  source: 100_000,
  /** errors reported at once */
  errors: 25,
  /** components nested inside each other */
  depth: 16,
  /** components in one widget */
  elements: 1_500,
  /** characters in one string, unless the argument says otherwise */
  string: 2_000,
  /** characters in one table cell */
  cell: 300,
  text: 8_000,
  markdown: 30_000,
  code: 30_000,
  codeLines: 400,
  answer: 4_000,
  /** an Image src: a path, or a small data: URI. Larger pictures belong in a file */
  src: 100_000,
  children: 40,
  tabs: 12,
  tableRows: 100,
  tableCols: 16,
  bars: 40,
  points: 200,
  series: 8,
  axes: 16,
  dagNodes: 60,
  dagEdges: 150,
  entities: 20,
  fields: 30,
  relations: 40,
  zones: 8,
  zoneNodes: 12,
  /** nodes and links in one InfraMap: every link is a route search, and the cost climbs steeply past about 30 nodes */
  infraNodes: 30,
  infraLinks: 45,
  /** links on a GeoMap */
  links: 60,
  geoPoints: 100,
  faq: 30,
  steps: 100,
  /** pictures in one widget: Image components and `![alt](path)` lines together. Each can be megabytes */
  images: 12,
  /** Choice questions in one widget: they share one Send answers bar and one message */
  choices: 12,
  /** options of one Choice (the lower bound is 2) */
  choiceOptions: 6,
  /** characters in a Choice question and in one of its options (the message carries them as written) */
  question: 200,
  option: 120,
  /** characters of the user's own Other answer */
  other: 500,
} as const;

const S: T = "string";
const strs: T = { arr: S };
const kids: T = { arr: "child", max: LIMITS.children };
const tips: T = { arr: { comp: ["Tooltip"] } };
const p = (name: string, t: T, opt = false, max?: number): Param => ({ name, t, opt, ...(max ? { max } : {}) });
const e = (...v: string[]): T => ({ enum: v });
const color = p("color", e("accent", "muted", "dim", "success", "warning", "error"), true);

export const SPECS: CompSpec[] = [
  {
    name: "Stack",
    children: "children",
    params: [
      p("children", kids),
      p("direction", e("row", "column"), true),
      p("gap", e("none", "xs", "s", "m", "l", "xl"), true),
      p("wrap", "boolean", true),
    ],
    desc: 'Layout container. direction "column" (default) or "row". gap none|xs|s|m|l|xl (default m). wrap lets a row wrap.',
  },
  {
    name: "Row",
    children: "children",
    params: [p("children", { arr: { comp: ["Text", "Button"] }, max: LIMITS.children }, true)],
    desc: "One terminal line of text and inline buttons, clipped to the available width. Accepts text and numbers directly.",
  },
  {
    name: "Text",
    children: "text",
    params: [
      p("text", S, false, LIMITS.text),
      p("variant", e("title", "heading", "body", "muted", "code"), true),
      color,
    ],
    desc: "A line or paragraph of text (default body).",
  },
  {
    name: "Card",
    children: "children",
    params: [p("children", kids), p("title", S, true)],
    desc: "Bordered panel with an optional title.",
  },
  {
    name: "Metric",
    params: [
      p("label", S),
      p("value", S),
      p("delta", S, true),
      p("tone", e("good", "warn", "bad", "neutral"), true),
      p("tooltips", tips, true),
    ],
    desc: "KPI tile. value and delta are strings. tone colours the delta.",
  },
  {
    name: "Table",
    params: [
      p("columns", { arr: S, max: LIMITS.tableCols }),
      p("rows", { arr: { arr: "cell", max: LIMITS.tableCols }, max: LIMITS.tableRows }),
      p("tooltips", tips, true),
    ],
    desc: "Data table. rows is an array of rows, each the same length as columns (strings or numbers). Click headers to sort, cells to view/copy their full value, or copy CSV to export the displayed row order. Tooltip row numbers identify the original data rows even after sorting.",
  },
  {
    name: "BarChart",
    params: [
      p("labels", { arr: S, max: LIMITS.bars }),
      p("values", { arr: "number", max: LIMITS.bars }),
      p("title", S, true),
      p("unit", S, true),
      p("tooltips", tips, true),
    ],
    desc: "Bar chart of one series. labels and values are parallel arrays. unit is a suffix such as %.",
  },
  {
    name: "Callout",
    params: [p("text", S), p("tone", e("info", "success", "warn", "error"), true)],
    desc: "Highlighted note.",
  },
  {
    name: "Button",
    children: "label",
    params: [p("label", S), p("onClick", "callback", true), p("send", S, true, 500), p("copyUrl", S, true), color],
    desc: "onClick runs a local React callback. send submits a follow-up to this conversation. copyUrl copies a link. Choose one action; omitting all three sends the button label.",
  },
  {
    name: "TabItem",
    children: "content",
    helper: true,
    params: [p("label", S), p("content", kids)],
    desc: "One tab. Only valid inside Tabs.",
  },
  {
    name: "Tabs",
    children: "items",
    params: [p("items", { arr: { comp: ["TabItem"] }, min: 1, max: LIMITS.tabs })],
    desc: "Tabbed container.",
  },
  {
    name: "Markdown",
    params: [p("text", S, false, LIMITS.markdown)],
    desc: 'Rich text from markdown: headings, **bold**, *italic*, `code`, lists, > quotes, tables, fenced code, ---. A line that is only ![alt](path "caption") draws a picture (a local file or data: URI, as for Image).',
  },
  {
    name: "CodeBlock",
    params: [p("code", S, false, LIMITS.code), p("language", S, true), p("title", S, true)],
    desc: "Syntax highlighted code. language: python|js|ts|bash|sql|yaml|json|go|rust (others unhighlighted). Click copies it.",
  },
  {
    name: "Image",
    params: [p("src", S, false, LIMITS.src), p("alt", S, true), p("caption", S, true), p("tooltips", tips, true)],
    desc: "Kitty displays the image; other terminals show a frame with file details. For local files, the full path appears below the frame and wraps to the available width.",
  },
  {
    name: "DagNode",
    helper: true,
    params: [p("id", S), p("label", S), p("status", e("done", "running", "failed", "pending", "skipped"), true)],
    desc: "One DAG node.",
  },
  {
    name: "Dag",
    params: [
      p("nodes", { arr: { comp: ["DagNode"] }, min: 1, max: LIMITS.dagNodes }),
      p("edges", { arr: { arr: S }, max: LIMITS.dagEdges }),
      p("direction", e("LR", "TB"), true),
      p("title", S, true),
      p("tooltips", tips, true),
    ],
    desc: "Directed graph with automatic layered layout. edges are [fromId, toId] pairs. direction omitted = automatic.",
  },
  {
    name: "Entity",
    helper: true,
    params: [p("name", S), p("fields", { arr: S, max: LIMITS.fields })],
    desc: 'ERD table. fields are strings like "id uuid PK", "user_id uuid FK", "email text UNIQUE".',
  },
  {
    name: "Relation",
    helper: true,
    params: [p("from", S), p("to", S), p("kind", e("1:1", "1:N", "N:1", "N:M"), true), p("label", S, true)],
    desc: "ERD relation between two entity names. 1:N (default): the first entity is the one side.",
  },
  {
    name: "Erd",
    params: [
      p("entities", { arr: { comp: ["Entity"] }, min: 1, max: LIMITS.entities }),
      p("relations", { arr: { comp: ["Relation"] }, max: LIMITS.relations }),
      p("title", S, true),
      p("tooltips", tips, true),
    ],
    desc: "Entity-relationship diagram with crow's-foot relations.",
  },
  {
    name: "GeoPoint",
    helper: true,
    params: [
      p("label", S),
      p("lat", "number"),
      p("lon", "number"),
      p("tone", e("good", "warn", "bad", "info", "neutral"), true),
    ],
    desc: "Map pin in decimal degrees.",
  },
  {
    name: "GeoMap",
    params: [
      p("points", { arr: { comp: ["GeoPoint"] }, min: 1, max: LIMITS.geoPoints }),
      p("links", { arr: { arr: S }, max: LIMITS.links }, true),
      p("title", S, true),
      p("tooltips", tips, true),
    ],
    desc: "Offline world map (coarse coastlines) zoomed to fit the pins. links are [labelA, labelB] pairs drawn dashed.",
  },
  {
    name: "FaqItem",
    helper: true,
    params: [p("question", S), p("answer", S, false, LIMITS.answer)],
    desc: "One Q&A entry (answer is markdown). Only valid inside Faq.",
  },
  {
    name: "Faq",
    children: "items",
    params: [p("items", { arr: { comp: ["FaqItem"] }, min: 1, max: LIMITS.faq }), p("firstOpen", "boolean", true)],
    desc: "Collapsible Q&A list.",
  },
  {
    name: "Choice",
    params: [
      p("question", S, false, LIMITS.question),
      p("options", { arr: S, min: 2, max: LIMITS.choiceOptions }),
      p("hint", S, true),
      p("multiple", "boolean", true),
      p("other", "boolean", true),
    ],
    desc: "Stages answers until the user presses Send answers. multiple allows several selections. other (default true) offers a free-text answer.",
  },
  {
    name: "Series",
    helper: true,
    params: [p("category", S), p("values", { arr: "number", max: LIMITS.points })],
    desc: "One data series: name and numbers parallel to the chart labels.",
  },
  {
    name: "LineChart",
    params: [
      p("labels", { arr: S, max: LIMITS.points }),
      p("series", { arr: { comp: ["Series"] }, min: 1, max: LIMITS.series }),
      p("variant", e("linear", "natural", "step"), true),
      p("xLabel", S, true),
      p("yLabel", S, true),
      p("height", "number", true),
      p("tooltips", tips, true),
    ],
    desc: "Line chart over categories, several series. variant natural (smooth, default), linear or step.",
  },
  {
    name: "AreaChart",
    params: [
      p("labels", { arr: S, max: LIMITS.points }),
      p("series", { arr: { comp: ["Series"] }, min: 1, max: LIMITS.series }),
      p("variant", e("linear", "natural", "step"), true),
      p("xLabel", S, true),
      p("yLabel", S, true),
      p("height", "number", true),
      p("tooltips", tips, true),
    ],
    desc: "Filled STACKED area chart: series stack into a growing total.",
  },
  {
    name: "PieChart",
    params: [
      p("labels", strs),
      p("values", { arr: "number" }),
      p("variant", e("pie", "donut"), true),
      p("appearance", e("circular", "semiCircular"), true),
      p("tooltips", tips, true),
    ],
    desc: "Parts of a whole, at most 8 slices. Values are raw numbers, not percentages.",
  },
  {
    name: "RadarChart",
    params: [
      p("labels", { arr: S, min: 3, max: LIMITS.axes }),
      p("series", { arr: { comp: ["Series"] }, min: 1, max: LIMITS.series }),
      p("tooltips", tips, true),
    ],
    desc: "Radar chart: one axis per label, each series parallel to labels.",
  },
  {
    name: "InfraNode",
    helper: true,
    params: [
      p("id", S),
      p("label", S),
      p("kind", e("client", "gateway", "service", "gpu", "database", "storage", "queue", "cloud"), true),
      p("status", e("up", "degraded", "down", "unknown"), true),
      p("detail", S, true),
    ],
    desc: "One box inside an InfraZone. id is unique across the map.",
  },
  {
    name: "InfraZone",
    helper: true,
    params: [
      p("name", S),
      p("nodes", { arr: { comp: ["InfraNode"] }, min: 1, max: LIMITS.zoneNodes }),
      p("tone", e("neutral", "info", "good", "warn", "bad"), true),
    ],
    desc: "A labelled box that groups nodes.",
  },
  {
    name: "InfraLink",
    helper: true,
    params: [p("from", S), p("to", S), p("label", S, true), p("style", e("solid", "dashed"), true)],
    desc: "An arrow between two InfraNode ids.",
  },
  {
    name: "InfraMap",
    params: [
      p("zones", { arr: { comp: ["InfraZone"] }, min: 1, max: LIMITS.zones }),
      p("links", { arr: { comp: ["InfraLink"] }, max: LIMITS.infraLinks }),
      p("title", S, true),
      p("direction", e("LR", "TB"), true),
      p("tooltips", tips, true),
    ],
    desc: "Infrastructure map: zones are columns (LR, default) or rows (TB).",
  },
  {
    name: "SeqParticipant",
    helper: true,
    params: [p("id", S), p("label", S), p("kind", e("actor", "service", "database", "queue", "external"), true)],
    desc: "One column of a SequenceDiagram.",
  },
  {
    name: "SeqMessage",
    helper: true,
    params: [p("from", S), p("to", S), p("label", S), p("style", e("sync", "async", "return"), true), p("id", S, true)],
    desc: "An arrow between participant ids. from == to is a self-call.",
  },
  {
    name: "SeqNote",
    helper: true,
    params: [p("over", S), p("text", S), p("to", S, true)],
    desc: "A note over a participant, or spanning to another.",
  },
  {
    name: "SeqGroup",
    helper: true,
    params: [
      p("kind", e("alt", "opt", "loop", "par")),
      p("label", S),
      p("steps", { arr: { comp: ["SeqMessage", "SeqNote", "SeqGroup"] }, max: LIMITS.steps }),
      p("elseSteps", { arr: { comp: ["SeqMessage", "SeqNote", "SeqGroup"] }, max: LIMITS.steps }, true),
      p("elseLabel", S, true),
    ],
    desc: "A frame around steps. elseSteps adds a dashed divider and a second branch.",
  },
  {
    name: "SequenceDiagram",
    params: [
      p("participants", { arr: { comp: ["SeqParticipant"] }, min: 1, max: 10 }),
      p("steps", { arr: { comp: ["SeqMessage", "SeqNote", "SeqGroup"] }, max: LIMITS.steps }),
      p("title", S, true),
      p("numbered", "boolean", true),
      p("tooltips", tips, true),
    ],
    desc: "Calls between participants: columns left to right, steps top to bottom.",
  },
  {
    name: "Tooltip",
    helper: true,
    params: [
      p("target", S),
      p("hint", S, true),
      p("detail", S, true),
      p("code", S, true),
      p("language", S, true),
      p("tone", e("info", "good", "warn", "bad"), true),
      p("link", S, true),
      p("linkLabel", S, true),
    ],
    desc: "Hover hint with an optional click-to-open panel for one element of the host component.",
  },
];

export const LIB = new Map(SPECS.map((s) => [s.name, s]));

/** What each Tooltip host accepts as `target`. Kept in one place so validation, rendering and the reference agree. */
export const TARGET_HELP: Record<string, string> = {
  Dag: "Use a DagNode id.",
  Erd: "Use an Entity name or entity.column.",
  InfraMap: "Use an InfraNode id, zone:<zone name>, or <fromId>><toId> for a link.",
  SequenceDiagram: "Use a SeqParticipant id or a SeqMessage id (a message needs an id to carry a tooltip).",
  Table: "Use row:N (1-based), col:<header> or cell:N.<header>.",
  Metric: "Use the metric's own label.",
  BarChart: "Use a bar label.",
  GeoMap: "Use a GeoPoint label, or A>B for a link.",
  Image: "Use the word image.",
  LineChart: "Use an x label (a category) or series:<name>.",
  AreaChart: "Use an x label (a category) or series:<name>.",
  PieChart: "Use a slice label.",
  RadarChart: "Use an axis label or series:<name>.",
};

export function tipTargets(el: El): string[] {
  const pr = el.props;
  const names = (xs: El[] | undefined, key: string): string[] =>
    (xs ?? []).map((x) => String(x.props?.[key] ?? "")).filter(Boolean);
  switch (el.type) {
    case "Dag":
      return names(pr.nodes, "id");
    case "Erd":
      return (pr.entities ?? []).flatMap((e: El) => [
        String(e.props.name),
        ...((e.props.fields ?? []) as string[]).map((f) => `${e.props.name}.${String(f).trim().split(/\s+/)[0]}`),
      ]);
    case "InfraMap":
      return [
        ...(pr.zones ?? []).flatMap((z: El) => [`zone:${z.props.name}`, ...names(z.props.nodes, "id")]),
        ...(pr.links ?? []).map((l: El) => `${l.props.from}>${l.props.to}`),
      ];
    case "SequenceDiagram": {
      const ids = names(pr.participants, "id");
      const walk = (steps: El[] | undefined) => {
        for (const s of steps ?? []) {
          if (s.type === "SeqMessage" && s.props.id) ids.push(String(s.props.id));
          else if (s.type === "SeqGroup") {
            walk(s.props.steps);
            walk(s.props.elseSteps);
          }
        }
      };
      walk(pr.steps);
      return ids;
    }
    case "Table": {
      const cols = ((pr.columns ?? []) as string[]).map(String);
      const rows = (pr.rows ?? []) as unknown[][];
      return [
        ...rows.map((_, i) => `row:${i + 1}`),
        ...cols.map((c) => `col:${c}`),
        ...rows.flatMap((_, i) => cols.map((c) => `cell:${i + 1}.${c}`)),
      ];
    }
    case "Metric":
      return [String(pr.label ?? "")];
    case "BarChart":
    case "PieChart":
      return ((pr.labels ?? []) as string[]).map(String);
    case "GeoMap":
      return [...names(pr.points, "label"), ...(pr.links ?? []).map((l: string[]) => `${l[0]}>${l[1]}`)];
    case "Image":
      return ["image"];
    case "LineChart":
    case "AreaChart":
    case "RadarChart":
      return [
        ...((pr.labels ?? []) as string[]).map(String),
        ...names(pr.series, "category").map((c) => `series:${c}`),
      ];
  }
  return [];
}

export interface El {
  type: string;
  instance?: number;
  diagnostics?: string[];
  imageErrors?: Record<number, string>;
  props: Record<string, any>;
  line: number;
}
