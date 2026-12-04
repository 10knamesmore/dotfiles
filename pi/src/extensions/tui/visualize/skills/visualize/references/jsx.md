# Visualize 组件

在 `visualize` 围栏中定义 `function App({ width })`。组件、`React` 和 `useJson` 在块内可直接使用。width 是可用列数。用 JSX 子元素填写 children；其他属性使用具名 props，组件数组可用 JSX 或 map 构造。

### Stack

`children: Array<component>; direction?: "row" | "column"; gap?: "none" | "xs" | "s" | "m" | "l" | "xl"; wrap?: boolean`

Layout container. direction "column" (default) or "row". gap none|xs|s|m|l|xl (default m). wrap lets a row wrap.

children: 0–40 items.

### Row

`children?: Array<Text | Button>`

One terminal line of text and inline buttons, clipped to the available width. Accepts text and numbers directly.

children: 0–40 items.

### Text

`children: text; variant?: "title" | "heading" | "body" | "muted" | "code"; color?: "accent" | "muted" | "dim" | "success" | "warning" | "error"`

A line or paragraph of text (default body).

children ≤ 8000 characters.

### Card

`children: Array<component>; title?: string`

Bordered panel with an optional title.

children: 0–40 items.

### Metric

`label: string; value: string; delta?: string; tone?: "good" | "warn" | "bad" | "neutral"; tooltips?: Array<Tooltip>`

KPI tile. value and delta are strings. tone colours the delta. Tooltip target: Use the metric's own label.

### Table

`columns: Array<string>; rows: Array<Array<string | number>>; tooltips?: Array<Tooltip>`

Data table. rows is an array of rows, each the same length as columns (strings or numbers). Click headers to sort, cells to view/copy their full value, or copy CSV to export the displayed row order. Tooltip row numbers identify the original data rows even after sorting. Tooltip target: Use row:N (1-based), col:<header> or cell:N.<header>.

columns: 0–16 items; rows: 0–100 items.

### BarChart

`labels: Array<string>; values: Array<number>; title?: string; unit?: string; tooltips?: Array<Tooltip>`

Bar chart of one series. labels and values are parallel arrays. unit is a suffix such as %. Tooltip target: Use a bar label.

labels: 0–40 items; values: 0–40 items.

### Callout

`text: string; tone?: "info" | "success" | "warn" | "error"`

Highlighted note.

### Button

`children: text; onClick?: () => void; send?: string; copyUrl?: string; color?: "accent" | "muted" | "dim" | "success" | "warning" | "error"`

onClick runs a local React callback. send submits a follow-up to this conversation. copyUrl copies a link. Choose one action; omitting all three sends the button label.

send ≤ 500 characters.

### TabItem

`label: string; children: Array<component>`

One tab. Only valid inside Tabs.

children: 0–40 items.

### Tabs

`children: Array<TabItem>`

Tabbed container.

children: 1–12 items.

### Markdown

`text: string`

Rich text from markdown: headings, **bold**, *italic*, `code`, lists, > quotes, tables, fenced code, ---. A line that is only ![alt](path "caption") draws a picture (a local file or data: URI, as for Image).

text ≤ 30000 characters.

### CodeBlock

`code: string; language?: string; title?: string`

Syntax highlighted code. language: python|js|ts|bash|sql|yaml|json|go|rust (others unhighlighted). Click copies it.

code ≤ 30000 characters.

### Image

`src: string; alt?: string; caption?: string; tooltips?: Array<Tooltip>`

Kitty displays the image; other terminals show a frame with file details. For local files, the full path appears below the frame and wraps to the available width. Tooltip target: Use the word image.

src ≤ 100000 characters.

### DagNode

`id: string; label: string; status?: "done" | "running" | "failed" | "pending" | "skipped"`

One DAG node.

### Dag

`nodes: Array<DagNode>; edges: Array<Array<string>>; direction?: "LR" | "TB"; title?: string; tooltips?: Array<Tooltip>`

Directed graph with automatic layered layout. edges are [fromId, toId] pairs. direction omitted = automatic. Tooltip target: Use a DagNode id.

nodes: 1–60 items; edges: 0–150 items.

### Entity

`name: string; fields: Array<string>`

ERD table. fields are strings like "id uuid PK", "user_id uuid FK", "email text UNIQUE".

fields: 0–30 items.

### Relation

`from: string; to: string; kind?: "1:1" | "1:N" | "N:1" | "N:M"; label?: string`

ERD relation between two entity names. 1:N (default): the first entity is the one side.

### Erd

`entities: Array<Entity>; relations: Array<Relation>; title?: string; tooltips?: Array<Tooltip>`

Entity-relationship diagram with crow's-foot relations. Tooltip target: Use an Entity name or entity.column.

entities: 1–20 items; relations: 0–40 items.

### GeoPoint

`label: string; lat: number; lon: number; tone?: "good" | "warn" | "bad" | "info" | "neutral"`

Map pin in decimal degrees.

### GeoMap

`points: Array<GeoPoint>; links?: Array<Array<string>>; title?: string; tooltips?: Array<Tooltip>`

Offline world map (coarse coastlines) zoomed to fit the pins. links are [labelA, labelB] pairs drawn dashed. Tooltip target: Use a GeoPoint label, or A>B for a link.

points: 1–100 items; links: 0–60 items.

### FaqItem

`question: string; answer: string`

One Q&A entry (answer is markdown). Only valid inside Faq.

answer ≤ 4000 characters.

### Faq

`children: Array<FaqItem>; firstOpen?: boolean`

Collapsible Q&A list.

children: 1–30 items.

### Choice

`question: string; options: Array<string>; hint?: string; multiple?: boolean; other?: boolean`

Stages answers until the user presses Send answers. multiple allows several selections. other (default true) offers a free-text answer.

question ≤ 200 characters; options: 2–6 items.

### Series

`category: string; values: Array<number>`

One data series: name and numbers parallel to the chart labels.

values: 0–200 items.

### LineChart

`labels: Array<string>; series: Array<Series>; variant?: "linear" | "natural" | "step"; xLabel?: string; yLabel?: string; height?: number; tooltips?: Array<Tooltip>`

Line chart over categories, several series. variant natural (smooth, default), linear or step. Tooltip target: Use an x label (a category) or series:<name>.

labels: 0–200 items; series: 1–8 items.

### AreaChart

`labels: Array<string>; series: Array<Series>; variant?: "linear" | "natural" | "step"; xLabel?: string; yLabel?: string; height?: number; tooltips?: Array<Tooltip>`

Filled STACKED area chart: series stack into a growing total. Tooltip target: Use an x label (a category) or series:<name>.

labels: 0–200 items; series: 1–8 items.

### PieChart

`labels: Array<string>; values: Array<number>; variant?: "pie" | "donut"; appearance?: "circular" | "semiCircular"; tooltips?: Array<Tooltip>`

Parts of a whole, at most 8 slices. Values are raw numbers, not percentages. Tooltip target: Use a slice label.

### RadarChart

`labels: Array<string>; series: Array<Series>; tooltips?: Array<Tooltip>`

Radar chart: one axis per label, each series parallel to labels. Tooltip target: Use an axis label or series:<name>.

labels: 3–16 items; series: 1–8 items.

### InfraNode

`id: string; label: string; kind?: "client" | "gateway" | "service" | "gpu" | "database" | "storage" | "queue" | "cloud"; status?: "up" | "degraded" | "down" | "unknown"; detail?: string`

One box inside an InfraZone. id is unique across the map.

### InfraZone

`name: string; nodes: Array<InfraNode>; tone?: "neutral" | "info" | "good" | "warn" | "bad"`

A labelled box that groups nodes.

nodes: 1–12 items.

### InfraLink

`from: string; to: string; label?: string; style?: "solid" | "dashed"`

An arrow between two InfraNode ids.

### InfraMap

`zones: Array<InfraZone>; links: Array<InfraLink>; title?: string; direction?: "LR" | "TB"; tooltips?: Array<Tooltip>`

Infrastructure map: zones are columns (LR, default) or rows (TB). Tooltip target: Use an InfraNode id, zone:<zone name>, or <fromId>><toId> for a link.

zones: 1–8 items; links: 0–45 items.

### SeqParticipant

`id: string; label: string; kind?: "actor" | "service" | "database" | "queue" | "external"`

One column of a SequenceDiagram.

### SeqMessage

`from: string; to: string; label: string; style?: "sync" | "async" | "return"; id?: string`

An arrow between participant ids. from == to is a self-call.

### SeqNote

`over: string; text: string; to?: string`

A note over a participant, or spanning to another.

### SeqGroup

`kind: "alt" | "opt" | "loop" | "par"; label: string; steps: Array<SeqMessage | SeqNote | SeqGroup>; elseSteps?: Array<SeqMessage | SeqNote | SeqGroup>; elseLabel?: string`

A frame around steps. elseSteps adds a dashed divider and a second branch.

steps: 0–100 items; elseSteps: 0–100 items.

### SequenceDiagram

`participants: Array<SeqParticipant>; steps: Array<SeqMessage | SeqNote | SeqGroup>; title?: string; numbered?: boolean; tooltips?: Array<Tooltip>`

Calls between participants: columns left to right, steps top to bottom. Tooltip target: Use a SeqParticipant id or a SeqMessage id (a message needs an id to carry a tooltip).

participants: 1–10 items; steps: 0–100 items.

### Tooltip

`target: string; hint?: string; detail?: string; code?: string; language?: string; tone?: "info" | "good" | "warn" | "bad"; link?: string; linkLabel?: string`

Hover hint with an optional click-to-open panel for one element of the host component.
