import { foregroundColors } from "./colors.ts";

export const callbackTypes = {
  void: "() => void",
  boolean: "(value: boolean) => void",
  string: "(value: string) => void",
  number: "(value: number) => void",
  canvasHeight: "number | ((width: number) => number)",
  canvasDraw: "(c: CanvasContext) => void",
  canvasClick: "(id: string, point?: CanvasPoint) => void",
  canvasHover: "(id: string | null) => void",
  canvasDrag: "(event: CanvasDrag) => void",
} as const;

export type T =
  | "string"
  | "number"
  | "boolean"
  | { callback: keyof typeof callbackTypes }
  | "cell"
  | "child"
  | "color"
  | "colors"
  | "inline"
  | { enum: readonly string[] }
  | { fields: readonly Param[] }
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
  rows: 1_500,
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
  input: 30_000,
  copy: 30_000,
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
const fileLinks: T = { arr: { comp: ["FileLink"] } };
export const inlineComponents = ["Span", "FileLink"] as const;
export const sceneParents: Record<string, readonly string[]> = {
  Scene: ["Viewport", "Frame", "Level"],
  Level: ["Frame"],
};
const p = (name: string, t: T, opt = false, max?: number): Param => ({ name, t, opt, ...(max ? { max } : {}) });
const e = (...v: string[]): T => ({ enum: v });
const color = p("color", "color", true);
const itemColors = p("colors", { arr: "color", max: LIMITS.bars }, true);
const numberControl = [
  p("label", S),
  p("value", "number"),
  p("onChange", { callback: "number" }),
  p("min", "number", true),
  p("max", "number", true),
  p("step", "number", true),
];
const textControl = [
  p("label", S),
  p("value", S, false, LIMITS.input),
  p("onChange", { callback: "string" }),
  p("placeholder", S, true),
  p("maxLength", "number", true),
];

export const SPECS: CompSpec[] = [
  {
    name: "Theme",
    children: "children",
    params: [
      p("colors", "colors", true),
      p("palette", { arr: "color", min: 1, max: LIMITS.bars }, true),
      p("children", kids),
    ],
    desc: `给子树中的颜色命名，或用 \`palette\` 指定图表循环使用的分类色。内层继承外层命名和色板，可单独覆盖。显式配色优先于色板。颜色值支持 \`#RGB\`、\`#RRGGBB\` 和 Pi 主题色：${[...foregroundColors].map((c) => `\`${c}\``).join("、")}。`,
  },
  {
    name: "Span",
    helper: true,
    children: "text",
    params: [p("text", S, false, LIMITS.text), color],
    desc: "在 Text 的句子里给一段文字或数值着色，与周围文字一起折行。",
  },
  {
    name: "Stack",
    children: "children",
    params: [
      p("children", kids),
      p("direction", e("row", "column"), true),
      p("gap", e("none", "xs", "s", "m", "l", "xl"), true),
      p("wrap", "boolean", true),
    ],
    desc: '默认纵向排列子组件，间距为 `m`。`direction="row"` 用于并排比较；子组件宽度不一时，加 `wrap` 可让放不下的内容另起一行。',
  },
  {
    name: "Viewport",
    children: "children",
    params: [
      p("height", "number", true),
      p("children", { arr: "child", min: 1, max: 1 }),
      p("initialZoom", "number", true),
      p("initialFrame", S, true),
      p("follow", S, true),
    ],
    desc: "浏览一个组件或 Scene。默认占终端行数的一半，随窗口调整；静态预览默认 24 行。用 `height` 固定高度（4–200 行，含一行工具栏）。`initialZoom` 为初始倍率（0.05–8），`initialFrame` 指定初始区域 ID。`follow` 指向要跟随的区域；手动移动后可在工具栏恢复跟随。",
  },
  {
    name: "Scene",
    helper: true,
    children: "children",
    params: [p("children", { arr: { comp: ["Frame"] }, min: 1, max: LIMITS.children })],
    desc: "将多个 Frame 放在同一坐标系中。Scene 独占 Viewport、Frame 或 Level 的内容。子场景共享外层视口。",
  },
  {
    name: "Frame",
    helper: true,
    children: "children",
    params: [
      p("id", S),
      p("x", "number"),
      p("y", "number"),
      p("w", "number"),
      p("h", "number"),
      p("title", S, true),
      p("active", "boolean", true),
      p("children", kids),
    ],
    desc: "x、y 是左上角在场景中的列、行坐标，w、h 是正整数宽高。同层区域不重叠，id 在一个视口内唯一。active 高亮区域。内容可以是普通组件或一组 Level。",
  },
  {
    name: "Level",
    helper: true,
    children: "children",
    params: [p("minWidth", "number", true), p("minHeight", "number", true), p("children", kids)],
    desc: "按声明顺序选最后一个符合条件的层级。阈值比较 Frame 投影后的完整列数和行数，平移裁剪不改变层级。首个 Level 省略阈值可作为摘要。",
  },
  {
    name: "Row",
    children: "children",
    params: [p("children", { arr: { comp: ["Text", "Button", "FileLink"] }, max: LIMITS.children }, true)],
    desc: "在一行内混排文字、数字、FileLink 和按钮，超出可用列数的部分会被裁切。可直接写文本子元素。",
  },
  {
    name: "Text",
    children: "text",
    params: [
      p("text", "inline", false, LIMITS.text),
      p("variant", e("title", "heading", "body", "muted", "code"), true),
      color,
    ],
    desc: "按可用列数折行显示文字，默认 `body`。文字、数字、Span 和 FileLink 一起折行；标题、次要说明和代码样式由 `variant` 指定。",
  },
  {
    name: "Canvas",
    params: [
      p("height", { callback: "canvasHeight" }),
      p("draw", { callback: "canvasDraw" }),
      p("onClick", { callback: "canvasClick" }, true),
      p("onHover", { callback: "canvasHover" }, true),
      p("onDrag", { callback: "canvasDrag" }, true),
    ],
    desc: "用 `draw(c)` 在空白画布上绘制字符和 Braille 点阵。`c.width` 是父组件分配的列数，`height` 指定行数或按列数计算行数。用 `c.region` 给图中区域绑定 ID，在事件回调中更新 React 状态。",
  },
  {
    name: "Card",
    children: "children",
    params: [p("children", kids), p("title", S, true)],
    desc: "将一组相关内容放进带边框的面板。`title` 显示在边框上，内部子组件纵向排列。",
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
    desc: "展示一个指标及其变化。`value` 和 `delta` 都是字符串，可以带单位和比较基准；`tone` 控制变化量的颜色。",
  },
  {
    name: "Table",
    params: [
      p("columns", { arr: S, max: LIMITS.tableCols }),
      p("rows", { arr: { arr: "cell", max: LIMITS.tableCols }, max: LIMITS.tableRows }),
      p("tooltips", tips, true),
    ],
    desc: "每行的单元格数与列数相同，值可以是字符串或数字。点列头排序，点单元格查看和复制原值，`copy CSV` 按当前显示顺序导出。排序后，Tooltip 的行号仍对应传给 `rows` 的原始顺序。",
  },
  {
    name: "BarChart",
    params: [
      p("labels", { arr: S, max: LIMITS.bars }),
      p("values", { arr: "number", max: LIMITS.bars }),
      itemColors,
      p("title", S, true),
      p("unit", S, true),
      p("tooltips", tips, true),
    ],
    desc: "比较一组数量。`labels[i]` 与 `values[i]` 一一对应，两个数组等长；`colors[i]` 指定该柱的颜色；`unit` 附在数值后，例如 `%` 或 `ms`。",
  },
  {
    name: "Callout",
    params: [p("text", S), p("tone", e("info", "success", "warn", "error"), true)],
    desc: "突出会影响读者判断的一条信息。正文用 `text` 传入；`tone` 决定提示的图标和颜色。",
  },
  {
    name: "Button",
    children: "label",
    params: [
      p("label", S),
      p("onClick", { callback: "void" }, true),
      p("send", S, true, 500),
      p("copy", S, true, LIMITS.copy),
      p("copyUrl", S, true),
      color,
    ],
    desc: "`onClick` 执行本地回调，`send` 发送后续请求，`copy` 原样复制文本，`copyUrl` 复制链接。只选一种动作；全部省略时，点击会发送按钮文字。",
  },
  {
    name: "TextInput",
    params: textControl,
    desc: `点击编辑单行文本。用 \`value\` 和 \`onChange\` 绑定 React 状态。Enter 完成，Esc 恢复编辑前的值，Tab 或 Shift+Tab 切换输入框。多行粘贴会去掉换行。设置 \`maxLength\` 可限制长度（1–${LIMITS.input}，默认 ${LIMITS.input}，按 JS 字符串长度计算）。`,
  },
  {
    name: "TextArea",
    params: [...textControl, p("rows", "number", true)],
    desc: `点击编辑多行文本，支持粘贴。Shift+Enter 换行，Enter 完成，Esc 恢复编辑前的值，Tab 或 Shift+Tab 切换输入框。\`rows\` 指正文预览行数（1–20，默认 3），\`maxLength\` 限制长度（1–${LIMITS.input}，默认 ${LIMITS.input}，按 JS 字符串长度计算）。`,
  },
  {
    name: "Checkbox",
    params: [p("label", S), p("checked", "boolean"), p("onChange", { callback: "boolean" })],
    desc: "点击标记或文字切换勾选。`checked` 决定显示状态，`onChange` 将新的布尔值传给回复块。",
  },
  {
    name: "RadioGroup",
    params: [p("label", S), p("options", { arr: S, min: 1 }), p("value", S), p("onChange", { callback: "string" })],
    desc: "在一组选项中单选；`value` 对应一个选项，点击其他选项时 `onChange` 收到选中的字符串。选项随可用宽度换行。",
  },
  {
    name: "NumberStepper",
    params: numberControl,
    desc: "点击 `−` 或 `+` 调整数值，`onChange` 收到新值。`min`、`max`、`step` 默认分别为 0、100、1；支持小数步长，到达端点后该方向停用。",
  },
  {
    name: "Slider",
    params: numberControl,
    desc: "单击轨道或按住左键拖动滑块，`onChange` 随数值变化触发。`min`、`max`、`step` 默认分别为 0、100、1；两个端点均可选。",
  },
  {
    name: "Collapsible",
    children: "children",
    params: [p("title", S), p("children", kids), p("defaultOpen", "boolean", true)],
    desc: "点击标题展开或折叠任意子组件。默认折叠，`defaultOpen` 在首次显示时展开；折叠保留子组件状态。",
  },
  {
    name: "TabItem",
    children: "content",
    helper: true,
    params: [p("label", S), p("content", kids)],
    desc: "`label` 是标签栏里的名称；子元素是选中该标签后显示的内容。",
  },
  {
    name: "Tabs",
    children: "items",
    params: [p("items", { arr: { comp: ["TabItem"] }, min: 1, max: LIMITS.tabs })],
    desc: "在同一块中切换多个视图。先放能回答主要问题的标签，再将明细或其他视角放入后续标签。",
  },
  {
    name: "Markdown",
    params: [p("text", S, false, LIMITS.markdown)],
    desc: '用 `text` 传入 Markdown，可写标题、加粗、斜体、行内代码、列表、引用、表格、代码块及分隔线。图片语法 `![说明](path "标题")` 独占一行时，按 Image 的方式显示本地图片或 data URI。',
  },
  {
    name: "CodeBlock",
    params: [p("code", S, false, LIMITS.code), p("language", S, true), p("title", S, true)],
    desc: "展示可点击复制的代码，`code` 保留原有换行。`language` 为 `python`、`js`、`ts`、`bash`、`sql`、`yaml`、`json`、`go`、`rust` 时支持高亮，其他语言以纯文本显示。",
  },
  {
    name: "Image",
    params: [p("src", S, false, LIMITS.src), p("alt", S, true), p("caption", S, true), p("tooltips", tips, true)],
    desc: '将 `src` 换成已有截图的路径或 base64 data URI，支持 PNG、JPEG、GIF、WebP。支持 Kitty graphics protocol 时显示图片，否则显示带文件信息的边框。本地文件的完整路径在下方折行显示。对照多张图片时，用 `<Stack direction="row">` 并排放置独立的 `<Image>`，regular 模式会纵向排列。\n\n在 fullscreen 中点击图片打开大图。滚轮在指针处缩放，按住左键拖动平移，也可用 `+` / `-` 缩放。`←` / `→` 切换当前组件中的图片，单图时左右平移。点 `Fit` 看全图，`1:1` 查看实际像素，`Save` 将当前图片保存到 `~/Downloads`，`Close` 或 `Esc` 返回。有 Tooltip 详情时用 Shift+点击展开。',
  },
  {
    name: "Timeline",
    params: [
      p("axis", e("sequence", "time")),
      p("view", e("overview", "detail", "both"), true),
      p(
        "overview",
        {
          fields: [
            p("metric", e("count", "sum"), true),
            p("unit", S, true),
            p("thresholds", { arr: "number", min: 3, max: 3 }, true),
            p("categories", { arr: { fields: [p("tag", S), p("color", "color")] } }, true),
          ],
        },
        true,
      ),
      p("tracks", { arr: { fields: [p("id", S), p("label", S)] }, min: 1, max: 32 }),
      p("events", {
        arr: {
          fields: [
            p("id", S),
            p("track", S),
            p("at", "number"),
            p("name", S),
            p("tags", strs, true),
            p("meta", S, true),
            p("summary", S, true),
            p("group", S, true),
            p("value", "number", true),
          ],
        },
        min: 1,
        max: 20000,
      }),
      p("links", { arr: { fields: [p("from", S), p("to", S)] }, max: 20000 }, true),
      p(
        "ranges",
        { arr: { fields: [p("label", S), p("from", "number"), p("to", "number"), p("track", S, true)] } },
        true,
      ),
      p("title", S, true),
    ],
    desc: '多条轨道共用横轴。`sequence` 按 `at` 从小到大等距排列不同位置；`time` 按 Unix 毫秒的实际间隔定位，刻度使用 UTC。`links` 的 `from` 和 `to` 引用事件 ID。`ranges` 使用与 `at` 相同的坐标，包含两端；省略 `track` 的范围覆盖所有轨道。`╰`、`╯` 标出真实端点，`‹`、`›` 表示范围延续到视窗外。\n\n省略 `view` 时，标签能排下就显示详图，拥挤时增加 Braille 总览。也可指定 `overview` 只看总览、`detail` 只看详图，或 `both` 联动显示。点击总览定位，横拖选区，拖动视窗括线平移。\n\n总览默认按每轨、每半字符统计事件数。要看业务量，给每个事件提供非负数值 `value`，例如处理行数，再传入 `overview={{ metric: "sum", unit: "行", thresholds: [10000, 12000, 14000] }}`。零值留空，正值至少画一个点；三个递增的正阈值是第 2、3、4 个点的下限，默认 `[2, 4, 8]`。悬停显示整格两个半字符的合计及单位。\n\n`overview.categories` 按事件的 `tags` 着色。例如 `[{ tag: "补录", color: "warning" }, { tag: "实时", color: "accent" }]` 会在两类事件共占一格时使用排在前面的补录色。图例按声明顺序列出类别；悬停可读出该格采用的类别。\n\n详图按需用两层排列标签，仍有重叠时用 `‹`、`›` 翻页。点击事件或其标签可高亮同 `group` 的事件；点击段名或括线高亮范围内的事件。',
  },
  {
    name: "DagNode",
    helper: true,
    params: [p("id", S), p("label", S), p("status", e("done", "running", "failed", "pending", "skipped"), true), color],
    desc: "`id` 在图内唯一，供边、Tooltip 和 FileLink 引用；`label` 是显示名称。需要看执行进度时可加 `status`。",
  },
  {
    name: "FileLink",
    helper: true,
    children: "text",
    params: [p("path", S), p("line", "number", true), p("target", S, true), p("text", S, true, LIMITS.text)],
    desc: "`path` 填绝对路径或相对于会话工作目录的路径，`line` 从 1 开始，省略时只打开文件。\n\n在 `Text` 或 `Row` 中，把可点击的文字写在标签内。在 `Dag.links` 或 `SequenceDiagram.links` 中用 `target` 指定节点、参与者或消息的 ID。每个目标只绑定一个位置。可搭配悬停 `hint`；带 `detail`、`code` 或 `link` 的 Tooltip 优先打开详情。",
  },
  {
    name: "Dag",
    params: [
      p("nodes", { arr: { comp: ["DagNode"] }, min: 1, max: LIMITS.dagNodes }),
      p("edges", { arr: { arr: S }, max: LIMITS.dagEdges }),
      p("edgeColors", { arr: "color", max: LIMITS.dagEdges }, true),
      p("links", { ...fileLinks, max: LIMITS.dagNodes }, true),
      p("direction", e("LR", "TB"), true),
      p("title", S, true),
      p("tooltips", tips, true),
    ],
    desc: "画依赖、分支与汇合。边写成 `[起点 ID, 终点 ID]`，两端都要出现在 `nodes` 里。省略 `direction` 时自动布局，也可指定从左到右或从上到下。用 `links` 让读者点击节点打开源码。",
  },
  {
    name: "Entity",
    helper: true,
    params: [p("name", S), p("fields", { arr: S, max: LIMITS.fields }), color],
    desc: "用 `name` 标识实体，`fields` 每项写作“字段名 类型 标记”，例如 `id uuid PK`、`user_id uuid FK`、`email text UNIQUE`。",
  },
  {
    name: "Relation",
    helper: true,
    params: [p("from", S), p("to", S), p("kind", e("1:1", "1:N", "N:1", "N:M"), true), p("label", S, true), color],
    desc: "`from` 和 `to` 填实体名称。默认 `1:N`，即一个 `from` 实体对应多个 `to` 实体。",
  },
  {
    name: "Erd",
    params: [
      p("entities", { arr: { comp: ["Entity"] }, min: 1, max: LIMITS.entities }),
      p("relations", { arr: { comp: ["Relation"] }, max: LIMITS.relations }),
      p("title", S, true),
      p("tooltips", tips, true),
    ],
    desc: "同时展示实体、字段和关系基数。每个实体名称唯一；关系两端引用该图里的实体。",
  },
  {
    name: "GeoPoint",
    helper: true,
    params: [
      p("label", S),
      p("lat", "number"),
      color,
      p("lon", "number"),
      p("tone", e("good", "warn", "bad", "info", "neutral"), true),
    ],
    desc: "用十进制度数表示位置：`lat` 纬度在 −90 到 90 之间，`lon` 经度在 −180 到 180 之间。`label` 在图内唯一。",
  },
  {
    name: "GeoMap",
    params: [
      p("points", { arr: { comp: ["GeoPoint"] }, min: 1, max: LIMITS.geoPoints }),
      p("links", { arr: { arr: S }, max: LIMITS.links }, true),
      p("title", S, true),
      p("tooltips", tips, true),
    ],
    desc: "在离线世界地图上标点，视图根据点的位置缩放。`links` 每项为两个点的 `label`，在图上以虚线相连。",
  },
  {
    name: "FaqItem",
    helper: true,
    params: [p("question", S), p("answer", S, false, LIMITS.answer)],
    desc: "`question` 用作可展开的标题，`answer` 支持 Markdown。",
  },
  {
    name: "Faq",
    children: "items",
    params: [p("items", { arr: { comp: ["FaqItem"] }, min: 1, max: LIMITS.faq }), p("firstOpen", "boolean", true)],
    desc: "按问题展开或折叠答案；加 `firstOpen` 可在初始视图展开第一项。",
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
    desc: "点击选项会暂存答案；同一块内的问题共用 `Send answers`，由读者一次提交。`multiple` 允许多选，`other` 默认开启，允许自行填写。",
  },
  {
    name: "Series",
    helper: true,
    params: [p("category", S), p("values", { arr: "number", max: LIMITS.points }), color],
    desc: "`category` 是图例里的系列名称。`values[i]` 对应图上的 `labels[i]`，数值个数要与标签数一致。",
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
    desc: "沿等间距的分类轴比较多组数值。每个系列共用同一组标签。`natural` 平滑连接（默认），`linear` 用直线连接采样点，`step` 画阶梯。",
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
    desc: "按 `series` 顺序堆叠填充面积，顶部轮廓是各项之和。适用于同单位、可相加的量，例如每天来自不同渠道的订单数。",
  },
  {
    name: "PieChart",
    params: [
      p("labels", strs),
      p("values", { arr: "number" }),
      p("variant", e("pie", "donut"), true),
      itemColors,
      p("appearance", e("circular", "semiCircular"), true),
      p("tooltips", tips, true),
    ],
    desc: "展示同一个整体的构成，最多 8 项。传入原始非负数值，每个值对应一个标签，图表根据总和计算占比。`colors[i]` 对应输入顺序中的第 i 项，扇区和图例使用同色。",
  },
  {
    name: "RadarChart",
    params: [
      p("labels", { arr: S, min: 3, max: LIMITS.axes }),
      p("series", { arr: { comp: ["Series"] }, min: 1, max: LIMITS.series }),
      p("tooltips", tips, true),
    ],
    desc: "每个标签是一条轴，每组数据按相同的轴顺序传值。选用可在同一尺度上解读的指标，例如各科得分率。",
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
      color,
    ],
    desc: "表示分区里的一个节点。`id` 在整张图中唯一；`kind` 表示职责，`status` 表示服务状态，`detail` 可标端口或副本数。",
  },
  {
    name: "InfraZone",
    helper: true,
    params: [
      p("name", S),
      p("nodes", { arr: { comp: ["InfraNode"] }, min: 1, max: LIMITS.zoneNodes }),
      p("tone", e("neutral", "info", "good", "warn", "bad"), true),
    ],
    desc: "把一组节点放进带名称的分区，例如部署环境或网络区域。",
  },
  {
    name: "InfraLink",
    helper: true,
    params: [p("from", S), p("to", S), p("label", S, true), p("style", e("solid", "dashed"), true), color],
    desc: '用 `from`、`to` 指定起点和终点的节点 ID。`label` 可标协议或数据，`style="dashed"` 将箭头画成虚线。',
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
    desc: "按分区画节点和连接，整张图最多 30 个节点。`LR` 横向排列分区（默认），`TB` 纵向排列。",
  },
  {
    name: "SeqParticipant",
    helper: true,
    params: [p("id", S), p("label", S), p("kind", e("actor", "service", "database", "queue", "external"), true), color],
    desc: "表示时序图的一列。`id` 在图内唯一，供消息和注释引用；`label` 是读者看到的名称。",
  },
  {
    name: "SeqMessage",
    helper: true,
    params: [
      p("from", S),
      p("to", S),
      p("label", S),
      p("style", e("sync", "async", "return"), true),
      p("id", S, true),
      color,
    ],
    desc: "从 `from` 指向 `to`，两者均为参与者 ID；相同表示自调用。`style` 区分同步、异步和返回。给消息绑定 FileLink 或 Tooltip 时，指定图内唯一的 `id`。",
  },
  {
    name: "SeqNote",
    helper: true,
    params: [p("over", S), p("text", S), p("to", S, true)],
    desc: "将注释放在 `over` 指定的参与者上方；填入另一参与者的 ID 作为 `to` 可让注释横跨两列。",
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
    desc: "用 `alt`、`opt`、`loop` 或 `par` 为一组步骤加框。`steps` 是框内步骤；`elseLabel` 和 `elseSteps` 在虚线下添加第二条分支。",
  },
  {
    name: "SequenceDiagram",
    params: [
      p("participants", { arr: { comp: ["SeqParticipant"] }, min: 1, max: 10 }),
      p("steps", { arr: { comp: ["SeqMessage", "SeqNote", "SeqGroup"] }, max: LIMITS.steps }),
      p("title", S, true),
      p("numbered", "boolean", true),
      p("links", fileLinks, true),
      p("tooltips", tips, true),
    ],
    desc: "`participants` 从左到右列出参与者，`steps` 从上到下排列消息、注释和分组。消息默认编号，`numbered={false}` 可隐藏编号。用 `links` 把参与者绑定到定义，把消息绑定到调用处。",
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
    desc: "给图中的一个元素绑定提示。悬停显示 `hint`，点击可查看 `detail` 或 `code`。`target` 的写法见宿主组件页；同一组件最多 12 个 Tooltip，每个目标只能绑定一个。",
  },
];

export const LIB = new Map(SPECS.map((s) => [s.name, s]));

/** What each Tooltip host accepts as `target`. Kept in one place so validation, rendering and the reference agree. */
export const TARGET_HELP: Record<string, string> = {
  Dag: "填写节点 ID，例如 `build`。",
  Erd: "填写实体名或 `实体名.字段名`，例如 `tasks.project_id`。",
  InfraMap: "节点用 ID，分区用 `zone:分区名`，连接用 `起点ID>终点ID`，例如 `api>db`。",
  SequenceDiagram: "填写参与者或消息的 ID；需要绑定提示或源码的消息要显式指定 `id`。",
  Table: "用 `row:N` 指定行、`col:列名` 指定列、`cell:N.列名` 指定单元格。原始行号从 1 开始。",
  Metric: "填写指标的 `label`。",
  BarChart: "填写柱子对应的标签。",
  GeoMap: "点用 `label`，连线用 `起点标签>终点标签`。",
  Image: "固定填写 `image`。",
  LineChart: "填写横轴标签或 `series:系列名称`。",
  AreaChart: "填写横轴标签或 `series:系列名称`。",
  PieChart: "填写扇区对应的标签。",
  RadarChart: "填写轴标签或 `series:系列名称`。",
};

export function tipTargets(el: El): string[] {
  const pr = el.props;
  const names = (xs: El[] | undefined, key: string): string[] =>
    (xs ?? []).map((x) => String(x.props?.[key] ?? "")).filter(Boolean);
  switch (el.type) {
    case "Dag": {
      return names(pr.nodes, "id");
    }
    case "Erd": {
      return (pr.entities ?? []).flatMap((e: El) => [
        String(e.props.name),
        ...((e.props.fields ?? []) as string[]).map((f) => `${e.props.name}.${String(f).trim().split(/\s+/)[0]}`),
      ]);
    }
    case "InfraMap": {
      return [
        ...(pr.zones ?? []).flatMap((z: El) => [`zone:${z.props.name}`, ...names(z.props.nodes, "id")]),
        ...(pr.links ?? []).map((l: El) => `${l.props.from}>${l.props.to}`),
      ];
    }
    case "SequenceDiagram": {
      const ids = names(pr.participants, "id");
      const walk = (steps: El[] | undefined) => {
        for (const s of steps ?? []) {
          if (s.type === "SeqMessage" && s.props.id) {
            ids.push(String(s.props.id));
          } else if (s.type === "SeqGroup") {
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
    case "Metric": {
      return [String(pr.label ?? "")];
    }
    case "BarChart":
    case "PieChart": {
      return ((pr.labels ?? []) as string[]).map(String);
    }
    case "GeoMap": {
      return [...names(pr.points, "label"), ...(pr.links ?? []).map((l: string[]) => `${l[0]}>${l[1]}`)];
    }
    case "Image": {
      return ["image"];
    }
    case "LineChart":
    case "AreaChart":
    case "RadarChart": {
      return [
        ...((pr.labels ?? []) as string[]).map(String),
        ...names(pr.series, "category").map((c) => `series:${c}`),
      ];
    }
  }
  return [];
}

export interface El {
  palette?: string[];
  colorNames?: ReadonlyMap<string, string>;
  spans?: El[];
  type: string;
  instance?: number;
  diagnostics?: string[];
  imageErrors?: Record<number, string>;
  props: Record<string, any>;
  line: number;
}
