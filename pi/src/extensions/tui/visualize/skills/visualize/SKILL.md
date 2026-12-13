---
name: visualize
description: 在 Pi 回复中解释调用流程、比较数据或让读者调整参数观察结果时使用。任何时候当用可视化/交互图表阐释更清晰时， 优先,主动使用此技能
---

# 在 Pi 回复中做可视化

把 `function App({ width, cwd })` 写在回复的顶层 `visualize` 围栏中。`cwd` 是会话工作目录，`useFile` 和 `useJson` 都从这里解析相对路径。`width` 是可用列数：并排的内容放不下时，可切换 `Stack` 的方向或让按钮换行。每块独立运行 React，`React`、终端组件和文件 Hook 可直接使用；也可以定义函数组件来组合它们。多个视图要共享选择时，把状态放在它们共同的父组件里。

用任务里的名称和数据，中文标注含义与单位。默认视图就应能回答读者的问题；交互用来改变条件、核对数值或查看某处的细节。图旁的说明指出一个值得看的差异或原因。

默认配色跟随 Pi。需要读者跨图追踪同一个对象时，用 [Theme] 给它的颜色命名，在节点、连线、数据系列和文字里复用 `color`。用 [Span] 给句中的词或数值着色；用 `Theme.palette` 为图表指定循环色板。

## 场景示例

**哪个接口的慢请求最值得看？** 下例用同一组示例数据切换 P50 和 P95。搜索接口的中位延迟最低，P95 却最高。点击按钮只改变这张图。

```visualize
function App() {
  const [stat, setStat] = React.useState("P95");
  const next = stat === "P95" ? "P50" : "P95";
  const samples = [
    { name: "搜索", P50: 18, P95: 210 },
    { name: "详情", P50: 32, P95: 76 },
    { name: "列表", P50: 24, P95: 91 },
  ];
  return <Stack gap="s">
    <BarChart title={`接口延迟 · ${stat}`} unit="ms"
      labels={samples.map(s => s.name)} values={samples.map(s => s[stat])} />
    <Button onClick={() => setStat(next)}>查看 {next}</Button>
  </Stack>;
}
```

**缓存未命中时，多了哪一次调用？** 把两条路径共有的查询放在分支外，只把额外的数据库访问放进 `opt`。参与者的 `id` 供消息引用，`label` 显示给读者。

```visualize
function App() {
  return <SequenceDiagram
    participants={[
      <SeqParticipant id="api" label="API" />,
      <SeqParticipant id="cache" label="缓存" />,
      <SeqParticipant id="db" label="数据库" />,
    ]}
    steps={[
      <SeqMessage from="api" to="cache" label="查商品" />,
      <SeqGroup kind="opt" label="缓存未命中" steps={[
        <SeqMessage from="api" to="db" label="读商品" />,
        <SeqMessage from="db" to="api" label="商品记录" style="return" />,
      ]} />,
    ]} />;
}
```

## 读取本地数据和 JSX

**JSON 数据。** `useJson(path)` 返回解析后的值。例如会话工作目录的 `timings.json` 内容为 `[{"service":"搜索","ms":210},{"service":"详情","ms":76}]`，可直接生成可排序、可复制的表：

```visualize
function App() {
  const samples = useJson("timings.json");
  return <Table columns={["服务", "耗时 (ms)"]} rows={samples.map(s => [s.service, s.ms])} />;
}
```

**自定义文本格式。** `useFile(path)` 在组件中返回 UTF-8 字符串，保留空白和换行。例如 `timings.tsv` 每行是服务名和毫秒数，用制表符分隔，无表头：

```visualize
function App() {
  const text = useFile("timings.tsv");
  const rows = text.split(/\r?\n/).filter(Boolean).map(line => {
    const [service, ms] = line.split("\t");
    return [service, Number(ms)];
  });
  return <Table columns={["服务", "耗时 (ms)"]} rows={rows} />;
}
```

两个 Hook 都在挂载或路径变化时读取普通文件，单文件上限 4 MiB。点击、排序和调整宽度复用快照。

**整份 JSX 已经在文件里。** 例如把上面的 `App` 保存为 `report.jsx`，在顶层 `visualize` 围栏里单独写这一行：

```visualize
useFile("report.jsx")
```

这种写法会编译并执行文件，只引用可信的 JSX。路径写成字符串字面量。会话只保存围栏内容，恢复时会重读外部 JSX 和数据，块内交互状态重置。

**复用已有组件。** 例如 `charts/Slow.jsx` 已经导出 `export default function Slow({ ms }) { return <Text>{ms} ms</Text>; }`，可以在新回复中导入它，为这次分析设置初始值：

```visualize
import Slow from "./charts/Slow.jsx";
function App() {
  const [ms, setMs] = React.useState(210);
  return <Stack gap="s">
    <Slow ms={ms} />
    <Slider label="耗时" min={0} max={500} value={ms} onChange={setMs} />
    <Button copy={JSON.stringify({ms})}>复制参数</Button>
  </Stack>;
}
```

静态导入写 `./` 或 `../` 及明确的 `.jsx`、`.js`、`.tsx`、`.ts` 后缀。内联入口从 `cwd` 解析，文件内从导入方目录解析；所有数据 Hook 仍从 `cwd` 解析。同一块按规范化路径去重，连同入口最多 32 份源码、合计 100,000 字符。避免循环依赖、第三方包和动态导入。要重现一次分析，保留对应版本的组件、数据和选中对象 ID，在新入口显式传入。

## 跟踪变化

**正在写入的文件。** `useLiveFile(path)` 和 `useLiveJson(path)` 返回 `{ value, error }`。首次读取失败时 `value` 是 `undefined`，后续失败保留上次成功值。把错误和已有结果一起显示，写完后自动恢复。单文件上限 4 MiB。例如 `progress.json` 中有 `{"done": 12, "total": 80}`：

```visualize
function App() {
  const { value, error } = useLiveJson("progress.json");
  return <Stack gap="s">
    {error && <Text color="warning">{error}</Text>}
    {value && <Metric label="已完成" value={`${value.done} / ${value.total}`} />}
  </Stack>;
}
```

**日志尾部。** `useLog("build.log", { lines: 50, follow })` 的 `value` 是字符串数组。默认 200 行，可选 1–2,000 行，最多取文件末尾 256 KiB；`truncated` 提示有更早的内容未显示。用 [Checkbox] 控制 `follow`：默认跟随，关闭时保留当前片段，重新开启时跳到最新。快速追加或轮转可能略过中间记录。每块最多同时订阅 16 个来源。

**跟随源码。** `useNvimLocation()` 返回 `{ path, line, modified, selection? }`，未配对或断开时为 `null`。与源码绝对路径比对，行号从 1 开始；用 `Math.min` 和 `Math.max` 比较 `line` 与 `selection?.anchor ?? line` 以兼顾反向选择。`selection.kind` 为 `line`、`char` 或 `block`，后两种的 `start_col` 和 `end_col` 分别按字符列或虚拟列计算。磁盘源码和未保存的 buffer 可能不同，`modified` 为真时只标出文件。

默认只用颜色或 `Frame.active` 标出位置，跳转用 [FileLink]。读者主动开启跟随后，再把对应 ID 传给 `Viewport.follow`。手动浏览会暂停跟随，可点 `Resume` 恢复。试用 `/visualize-gallery nvim` 查看带源码链接的 DAG 和时序图。

## 在终端预览

用 `visualize-preview --example Table --width 40` 看组件示例的窄屏布局。要预览自己的回复，用 `visualize-preview report.jsx` 读文件，或直接将围栏内的 JSX 传入 stdin：

```bash
visualize-preview --width 40 <<'JSX'
function App({ width }) {
  return <Stack direction={width >= 50 ? "row" : "column"}>
    <Metric label="已完成" value="10 项" /><Metric label="待处理" value="2 项" />
  </Stack>;
}
JSX
```

默认宽度为 60 列。从会话工作目录运行，数据 Hook 就能读到相同的文件。预览仅取初始快照，`useNvimLocation()` 返回 `null`。stdout 显示初始画面，stderr 给出诊断；组件出错时命令返回非零，画面保留可渲染的部分。

## 按问题查组件

从下表找出候选组件，打开链接看终端里的布局，再取用对应的 JSX。每页都有同一示例的初始渲染和完整写法；子组件放在父组件中展示。预览保留字符和间距，颜色和交互可在 Pi 中查看。

参数标 `?` 表示可选；`children` 写在标签内，`nodes`、`series`、`tooltips` 等具名参数按各自的类型传入。

| 读者要看什么或做什么                         | 组件与写法                                                                                                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 查具体值、比较数量、看单项指标               | [Table] 可以排序、查看单元格和复制 CSV；[BarChart] 比较同单位的数量；[Metric] 显示一个数值及其变化。                                                                                                                                          |
| 趋势、构成、多维差异                         | [LineChart] 比较各条趋势；[AreaChart] 堆叠可相加的量；[PieChart] 表示同一个整体的构成；[RadarChart] 对照同尺度的多个指标。折线、面积和雷达图用 [Series] 传入每组数据。                                                                        |
| 自定义图形、位布局、热力图、按坐标点击或拖动 | [Canvas] 在 `draw(c)` 中用 `c.width` 排布文字和方框，用 `c.dots` 画 Braille 点阵。`c.region` 声明交互区域，事件回调更新 React 状态。                                                                                                          |
| 步骤依赖、并行、汇合、源码导览               | [Dag] 用箭头连接 [DagNode] 的 ID，节点状态可标出失败或等待的位置。用 `links` 中的 [FileLink] 将节点绑定到已核对的文件和行号，点击打开源码。                                                                                                   |
| 哪些事件同时发生、某个范围覆盖哪些节点       | [Timeline] 让多条轨道共用时间轴或顺序轴。点线详图展示名称、tag、标识和摘要；密集数据用 Braille 总览拖选视窗。同一批次用同一个 `group`。                                                                                                       |
| 一次调用里谁先做什么                         | [SequenceDiagram] 每个 [SeqParticipant] 占一列，沿列从上往下读。[SeqMessage] 用箭头表示调用与返回；[SeqGroup] 给条件或循环加框；[SeqNote] 解释某一步。用 `links` 中的 [FileLink] 把参与者 ID 关联到定义，把消息 ID 关联到调用处。             |
| 部署在哪里、服务如何连接                     | [InfraMap] 用 [InfraZone] 分区、[InfraNode] 表示服务、[InfraLink] 连接两端；需要真实经纬度时用 [GeoMap] 和 [GeoPoint]。                                                                                                                       |
| 哪些记录相关，一条对应几条                   | [Erd] 用 [Entity] 列字段、[Relation] 标明关系的方向与基数。                                                                                                                                                                                   |
| 同一份内容如何组织与展开                     | [Stack] 横排或纵排；[Row] 在一行内混排文字和按钮；[Card] 将相关内容放在同一标题下。[Tabs] 和 [TabItem] 切换视图；[Faq] 和 [FaqItem] 按问题展开说明。                                                                                          |
| 看文字、代码、图片或局部证据                 | [Text] 显示可折行的文字；在 [Text] 或 [Row] 里用 [FileLink] 包住可点击的函数名或文件位置；[Markdown] 混排富文本；[CodeBlock] 提供可复制的代码；[Image] 显示本地图片；[Callout] 突出影响判断的提示；[Tooltip] 绑定到具体节点、数据点或单元格。 |
| 浏览大图或从架构总览放大到局部               | [Viewport] 直接包一个组件，默认占半屏；需要固定行数时再指定 `height`。多区用 [Scene] 放置不相交的 [Frame]，按完整投影宽高用 [Level] 切换摘要和细节。把跨层级选择留在父组件中。                                                                |
| 编辑文本、粘贴数据、复制结果                 | [TextInput] 和 [TextArea] 使用 `value`、`onChange` 绑定 React 状态。用 [Button] 的 `copy` 复制文本或 `JSON.stringify` 结果（最多 30,000 字符）。                                                                                              |
| 试一个条件、提出后续请求、提交选择           | [Button] 的 `onClick` 更新本地状态，`send` 将请求发给当前对话（最多 500 字符）。每个按钮选一个动作，省略动作会发送按钮文字。[Choice] 适合结合图表作决定，选好后点 `Send answers` 提交。单独收集决定用 `ask_user_questions`。                  |
| 当场过滤数据或调整参数                       | [Checkbox] 用 `[✓]` 开关一个条件，[RadioGroup] 用 `●` 标出单选项；精调数值用 [NumberStepper] 的 `[−] [+]`，连续试几个值可点选或拖动 [Slider]。把当前值和 `onChange` 绑定到同一份 React 状态，即可联动表格或图表。                             |
| 按需查看一组明细                             | [Collapsible] 的标题下可以放表格、图或其他控件；折叠后再次展开会保留其中的选择。                                                                                                                                                              |

在 Pi 中输入 `/visualize-gallery` 可预览组件，点 `source` 查看对应 JSX。需要读者指出图上的具体位置时，请他们点 `[ notes ]`，再点相应元素批注。

需要查看真实网页的颜色、间距或布局时，用实际名称和数据制作桌面端 dark theme HTML；macOS 用 `open`、Linux 用 `xdg-open` 打开。需要检查或操作页面时读取 `browser-use` skill。

[AreaChart]: references/AreaChart.md
[Theme]: references/Theme.md
[Span]: references/Span.md
[BarChart]: references/BarChart.md
[Button]: references/Button.md
[TextInput]: references/TextInput.md
[TextArea]: references/TextArea.md
[Viewport]: references/Viewport.md
[Scene]: references/Scene.md
[Frame]: references/Frame.md
[Level]: references/Level.md
[Callout]: references/Callout.md
[Card]: references/Card.md
[Canvas]: references/Canvas.md
[Choice]: references/Choice.md
[Checkbox]: references/Checkbox.md
[RadioGroup]: references/RadioGroup.md
[NumberStepper]: references/NumberStepper.md
[Slider]: references/Slider.md
[Collapsible]: references/Collapsible.md
[CodeBlock]: references/CodeBlock.md
[Dag]: references/Dag.md
[DagNode]: references/DagNode.md
[FileLink]: references/FileLink.md
[Entity]: references/Entity.md
[Erd]: references/Erd.md
[Faq]: references/Faq.md
[FaqItem]: references/FaqItem.md
[GeoMap]: references/GeoMap.md
[GeoPoint]: references/GeoPoint.md
[Image]: references/Image.md
[InfraLink]: references/InfraLink.md
[InfraMap]: references/InfraMap.md
[InfraNode]: references/InfraNode.md
[InfraZone]: references/InfraZone.md
[LineChart]: references/LineChart.md
[Markdown]: references/Markdown.md
[Metric]: references/Metric.md
[PieChart]: references/PieChart.md
[RadarChart]: references/RadarChart.md
[Relation]: references/Relation.md
[Row]: references/Row.md
[SeqGroup]: references/SeqGroup.md
[SeqMessage]: references/SeqMessage.md
[SeqNote]: references/SeqNote.md
[SeqParticipant]: references/SeqParticipant.md
[SequenceDiagram]: references/SequenceDiagram.md
[Series]: references/Series.md
[Stack]: references/Stack.md
[TabItem]: references/TabItem.md
[Table]: references/Table.md
[Timeline]: references/Timeline.md
[Tabs]: references/Tabs.md
[Text]: references/Text.md
[Tooltip]: references/Tooltip.md
