---
name: visualize
description: 在 Pi 回复中设计、绘制和改进交互式可视化。讲解模块架构、调用流程、算法与状态变化，比较数据、排查异常或让读者调参时，只要图能让问题更容易理解就主动使用。支持可缩放画布、源码跳转和 Neovim 联动。
---

# 在 Pi 回复中做可视化

先想好读者看完能做什么。比如「找出哪个接口的慢请求超标」「看出两条路径从哪里分开」「单步验证为什么没有漏掉第一个匹配项」。**让读者在首屏就能做出这个判断，或看见从哪里开始探索。**

**可视化应该利用人的视觉感知来降低理解成本。交互本身并不构成可视化。**

**用视觉传递信息， 不要让visualize变成可交互的文字**

## 从问题到画面

1. **挑出决定答案的事实。** 找到要比较的对象、要追踪的路径或会变化的状态。用任务里的名称、数据和单位；标明示意数据、假设和缺失值。解释现有代码时先核对定义和调用处。
2. **选择读法。** 比差异就把同一属性对齐，追路径就让箭头只表达一种关系，看变化就把不变的参照物留在原处。把主结论放在图旁，细节留给下一步。
3. **决定交互能多回答什么。** 读者需要同时比较的值放在一起。筛选、切换、缩放或单步操作用来回答后续问题。让当前条件可见，给出返回原视图的办法。
4. **先看渲染结果，再定稿。** 遇到读不出的差异、拥挤的连线或需要反复切换才能比较的值，先改信息组织，再调宽度和颜色。

按任务读对应的指南和案例。复杂图、多个视图或效果不理想时，先读[设计判断]，再查组件写法。

| 需要解决的问题                                  | 打开                                                 |
| ----------------------------------------------- | ---------------------------------------------------- |
| 怎么选图、安排主次、用颜色、组织空间和交互？    | [设计判断]：按读图任务选择表达，附研究依据和误读排查 |
| 怎么讲模块架构、从总览放大到源码、跟随 Neovim？ | [架构导览]：提取关系、核对调用、布局和语义缩放       |
| 怎么比较数值、变化幅度和阈值？                  | [数值比较]：同一份数据，换问题就换画法               |
| 怎么讲分支、调试过程、数据结构或算法？          | [路径与状态]：对齐共同步骤，单步观察变化             |
| 怎么加载本地 JSX、JSON、日志或编辑器位置？      | [文件与实时数据]：快照、订阅、路径和限制             |

## 写进回复

在顶层 `visualize` 围栏里定义 `function App({ width, cwd })`。`width` 是可用列数，`cwd` 是会话工作目录。React、终端组件和文件 Hook 已在作用域内。每块独立运行；需要联动的视图放进同一块，把状态留在共同的父组件里。

例如「100 ms 的预算够吗？」先画出各接口的 P95，调预算时让柱子留在原处，只更新判断。以下使用示例数据。

```visualize
function App() {
  const [budget, setBudget] = React.useState(100);
  const data = [["搜索", 210], ["列表", 91], ["详情", 76]];
  const over = data.filter(([, ms]) => ms > budget);
  return <Stack gap="xs">
    <Text variant="heading">{over.length ? `超出预算：${over.map(([name]) => name).join("、")}` : "全部在预算内"}</Text>
    <BarChart title="接口 P95 延迟（示例）" unit="ms"
      labels={data.map(([name]) => name)} values={data.map(([, ms]) => ms)}
      colors={data.map(([, ms]) => ms > budget ? "warning" : "muted")} />
    <Slider label="预算 (ms)" min={50} max={250} step={10} value={budget} onChange={setBudget} />
  </Stack>;
}
```

## 预览与修改

从会话工作目录运行 `visualize-preview report.jsx`，也可把围栏内的 JSX 传到 stdin。`visualize-preview --example Table --width 40` 可预览组件示例。默认 60 列，`--width` 可指定 24–4096 列。stdout 是初始画面，stderr 给出诊断；组件出错时退出码非零，仍可能输出部分画面。

```bash
visualize-preview --width 40 <<'JSX'
function App({ width }) {
  return <Stack direction={width >= 50 ? "row" : "column"}>
    <Metric label="已完成" value="10 项" /><Metric label="待处理" value="2 项" />
  </Stack>;
}
JSX
```

- **按读者的问题读一次输出。** 不看 JSX 能说出谁和谁在比、箭头表示什么、数字的单位是什么吗？去掉颜色后还认得出异常项吗？
- **检查最容易失效的布局。** 有宽窄分支就分别预览。遇到截断，先缩短标签、把单位移到标题、让控件换行；大图先缩小要解释的范围。放大后才出现的内容可用 `initialFrame` 单独预览。
- **检查交互后的画面。** 用有意义的另一组初始值预览分支或边界。CLI 只取初始快照，`useNvimLocation()` 返回 `null`。需要确认点击、拖动、颜色、订阅或真实跟随时，在 Pi 里操作；需要读取 Kitty 画面时用 `terminal-use`。

## 按问题查组件

打开相应参考页看终端预览、完整 JSX 和参数。`?` 表示可选；`children` 写在标签内，`nodes`、`series`、`tooltips` 等具名参数按声明传入。

| 读者要看什么或做什么           | 组件与取舍                                                                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 查值、对齐属性、比较多少       | [Table] 可排序和复制 CSV；[BarChart] 比同单位的量；[Metric] 突出单项值及变化。                                                                                         |
| 看趋势、构成、多维轮廓         | [LineChart] 看有序变化，[AreaChart] 堆叠可相加的量，[PieChart] 看一个整体的组成。[RadarChart] 适合量纲可比的轮廓；折线、面积和雷达图用 [Series]。                      |
| 追踪依赖、分支、汇合           | [Dag] 连接 [DagNode] 的 ID。用 `links` 中的 [FileLink] 把节点绑定到源码位置。                                                                                          |
| 看调用顺序或事件重叠           | [SequenceDiagram] 用 [SeqParticipant]、[SeqMessage]、[SeqGroup] 和 [SeqNote] 描述交互；[Timeline] 让多条轨道共用时间轴或顺序轴。                                       |
| 理解部署、地理位置和实体关系   | [InfraMap] 用 [InfraZone]、[InfraNode]、[InfraLink]；经纬度用 [GeoMap]、[GeoPoint]；表结构用 [Erd]、[Entity]、[Relation]。                                             |
| 从全景进入局部                 | [Viewport] 直接包单图，或用 [Scene] 放多个 [Frame]，用 [Level] 按投影尺寸切换内容。                                                                                    |
| 画位布局、热力图、定制几何图形 | [Canvas] 直接控制字符格、Braille 点阵和命中区域。按 `c.width` 排版，用 `c.measure` 量文字。                                                                            |
| 组织内容、分组、按需展开       | [Stack] 支持纵横布局和换行；[Row] 保持单行。[Card] 为一组内容命名；[Tabs]、[TabItem] 切换视图，[Collapsible]、[Faq]、[FaqItem] 展开细节。                              |
| 标注、解释、查看证据           | [Text] 内放 [Span]、[FileLink]；另有 [Markdown]、[CodeBlock]、[Image]、[Callout]、[Tooltip]。默认跟随 Pi 配色；[Theme] 可命名跨图复用的颜色，`palette` 控制循环色板。  |
| 过滤、调参、输入文本           | [Checkbox] 开关条件，[RadioGroup] 单选，[NumberStepper] 逐步调整，[Slider] 探索范围，[TextInput]、[TextArea] 编辑文本。用 `value` 或 `checked` 配合 `onChange`。       |
| 本地操作、复制、发给模型       | [Button] 的 `onClick`、`copy`（最多 30,000 字符）、`send`（最多 500 字符）互斥，省略动作会发送按钮文字。[Choice] 适合看图后作答；单独收集决定用 `ask_user_questions`。 |

在 Pi 用 `/visualize-gallery` 查看组件，点 `source` 看 JSX。读者可点 `[ notes ]` 后选中元素批注。需要展示真实网页的颜色、间距或布局时，用实际名称和数据制作桌面端 dark theme HTML；macOS 用 `open`、Linux 用 `xdg-open` 打开。需要检查或操作页面时读取 `browser-use` skill。

[设计判断]: design.md
[架构导览]: cookbook/architecture.md
[数值比较]: cookbook/comparison.md
[路径与状态]: cookbook/process.md
[文件与实时数据]: data.md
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
