/** JSX expressions for component reference pages. Helpers share the example that places them in their parent's prop. */
export const componentExamples = [
  {
    components: ["Theme", "Span"],
    caption: "缓存读取的柱子是青色，回源查询的柱子是紫色。句中的「回源查询」通过 `Span` 复用同一种紫色。",
    jsx: `<Theme colors={{ cache: "#56b6c2", origin: "#c678dd" }} palette={["cache", "origin"]}>
  <BarChart labels={["缓存读取", "回源查询"]} values={[18, 240]} unit="ms" />
  <Text>只有<Span color="origin">回源查询</Span>超过了 200 ms。</Text>
</Theme>`,
  },
  {
    components: ["Stack", "Metric"],
    jsx: `<Stack direction={width >= 50 ? "row" : "column"} gap="s">
  <Metric label="等待队列" value="12 项" delta="比上一分钟少 3 项" tone="good" />
  <Metric label="处理中" value="4 项" />
</Stack>`,
  },
  {
    components: ["Row", "Text"],
    caption: "提示和「查看错误」排在同一行，只有「查看错误」可点击。",
    jsx: `<Row>
  <Text>有 2 个任务失败。 </Text>
  <Button send="列出这两个失败任务的错误信息">查看错误</Button>
</Row>`,
  },
  {
    components: ["Button"],
    jsx: `<Button send="列出这两个失败任务的错误信息">查看错误</Button>`,
  },
  {
    components: ["Checkbox"],
    state: `const [failed, setFailed] = React.useState(false);`,
    jsx: `<Checkbox label="只看失败" checked={failed} onChange={setFailed} />`,
  },
  {
    components: ["RadioGroup"],
    state: `const [service, setService] = React.useState("全部");`,
    jsx: `<RadioGroup label="服务" options={["全部", "API", "Worker"]}
  value={service} onChange={setService} />`,
  },
  {
    components: ["NumberStepper", "Slider"],
    caption: "点上方的 `+`，两个读数一起变为 0.55；拖动下方的滑块也会更新同一个阈值。",
    state: `const [threshold, setThreshold] = React.useState(0.5);`,
    jsx: `<Stack gap="s">
  <NumberStepper label="阈值" min={0} max={1} step={0.05}
    value={threshold} onChange={setThreshold} />
  <Slider label="阈值" min={0} max={1} step={0.05}
    value={threshold} onChange={setThreshold} />
</Stack>`,
  },
  {
    components: ["Collapsible"],
    caption: "点「失败的请求」收起表格后，只留一行 `▸ 失败的请求`。",
    jsx: `<Collapsible title="失败的请求" defaultOpen>
  <Table columns={["路径", "HTTP"]} rows={[["/search", 503], ["/upload", 504]]} />
</Collapsible>`,
  },
  {
    components: ["Card", "Callout"],
    jsx: `<Card title="磁盘空间">
  <Metric label="可用空间" value="2 GiB" />
  <Callout tone="warn" text="本次导出预计需要 5 GiB。" />
</Card>`,
  },
  {
    components: ["Table", "Tooltip"],
    caption: "「查询」的 83 旁有 `◆`。悬停在该单元格上会显示「含等待连接的时间」。",
    jsx: `<Table
  columns={["阶段", "耗时 (ms)"]}
  rows={[["解析", 12], ["查询", 83]]}
  tooltips={[<Tooltip target="cell:2.耗时 (ms)" hint="含等待连接的时间" />]}
/>`,
  },
  {
    components: ["BarChart"],
    jsx: `<BarChart title="构建耗时" labels={["编译", "链接"]} values={[74, 16]} unit="s" />`,
  },
  {
    components: ["LineChart", "Series"],
    caption: "每条线对应图例中一个同色的系列。09:10 搜索升至 81 ms，详情仍在 30 ms。",
    jsx: `<LineChart
  labels={["09:00", "09:10", "09:20"]}
  series={[
    <Series category="搜索" values={[35, 81, 42]} />,
    <Series category="详情" values={[28, 30, 29]} />,
  ]}
  yLabel="P95 (ms)" variant="linear"
/>`,
  },
  {
    components: ["AreaChart"],
    caption: "网页订单在下层，移动端订单在上层，两层用颜色区分。周三的顶部对应 30 + 21 = 51 单。",
    jsx: `<AreaChart
  labels={["周一", "周二", "周三"]}
  series={[
    <Series category="网页" values={[20, 32, 30]} />,
    <Series category="移动端" values={[12, 15, 21]} />,
  ]}
  yLabel="订单数" variant="linear"
/>`,
  },
  {
    components: ["PieChart"],
    jsx: `<PieChart labels={["已用", "空闲"]} values={[48, 16]} variant="donut" />`,
  },
  {
    components: ["RadarChart"],
    jsx: `<RadarChart
  labels={["语法题", "阅读题", "写作题"]}
  series={[
    <Series category="甲组得分率 (%)" values={[80, 72, 65]} />,
    <Series category="乙组得分率 (%)" values={[70, 85, 60]} />,
  ]}
/>`,
  },
  {
    components: ["Tabs", "TabItem"],
    jsx: `<Tabs>
  <TabItem label="汇总"><Metric label="任务" value="12 项" /></TabItem>
  <TabItem label="按状态">
    <Table columns={["状态", "数量"]} rows={[["完成", 10], ["失败", 2]]} />
  </TabItem>
</Tabs>`,
  },
  {
    components: ["Faq", "FaqItem"],
    jsx: `<Faq firstOpen>
  <FaqItem question="备份保留多久？" answer="每日备份保留 **7 天**。" />
  <FaqItem question="去哪里找备份？" answer="在设置中打开 **存储 → 备份**。" />
</Faq>`,
  },
  {
    components: ["Choice"],
    jsx: `<Stack>
  <Table columns={["方案", "保留天数", "容量 (GiB)"]} rows={[["A", 7, 12], ["B", 30, 48]]} />
  <Choice question="采用哪种备份方案？" options={["A：保留 7 天", "B：保留 30 天"]} />
</Stack>`,
  },
  {
    components: ["Markdown"],
    jsx: `<Markdown text={"**导出范围**\\n\\n- 包含当前筛选的记录\\n- 时间统一为 UTC"} />`,
  },
  {
    components: ["CodeBlock"],
    jsx: `<CodeBlock title="慢查询" language="sql"
  code={"SELECT path, duration_ms\\nFROM requests\\nORDER BY duration_ms DESC\\nLIMIT 5;"} />`,
  },
  {
    components: ["Image"],
    caption: "Kitty 中图框内显示左蓝右绿的色样，下方显示图注。这里展示纯文本终端中的图片信息。",
    jsx: `<Image alt="配色色样" caption="左：主色；右：辅助色"
  src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAATElEQVR4nO3QMREAIAwEsPrCA2KwgB7soAcJjP0hd1GQmutGGWdHqfYRQYIECQrSPiJIkCBBQQQJEiRIkCBBggSFaB8RJEiQoCCCPh6TfIVEbYbTFAAAAABJRU5ErkJggg==" />`,
  },
  {
    components: ["Dag", "DagNode"],
    jsx: `<Dag
  nodes={[
    <DagNode id="source" label="源码" />,
    <DagNode id="build" label="编译" />,
    <DagNode id="lint" label="静态检查" />,
  ]}
  edges={[["source", "build"], ["source", "lint"]]}
/>`,
  },
  {
    components: ["Erd", "Entity", "Relation"],
    caption: "两个字段框各对应一个 `Entity`。「包含」连线右端的分叉表示一个项目可以有多个任务。",
    jsx: `<Erd
  entities={[
    <Entity name="projects" fields={["id uuid PK"]} />,
    <Entity name="tasks" fields={["id uuid PK", "project_id uuid FK"]} />,
  ]}
  relations={[<Relation from="projects" to="tasks" kind="1:N" label="包含" />]}
/>`,
  },
  {
    components: ["GeoMap", "GeoPoint"],
    jsx: `<GeoMap
  points={[
    <GeoPoint label="北京" lat={39.9} lon={116.4} />,
    <GeoPoint label="上海" lat={31.2} lon={121.5} />,
  ]}
  links={[["北京", "上海"]]}
/>`,
  },
  {
    components: ["InfraMap", "InfraZone", "InfraNode", "InfraLink"],
    caption: "外框对应部署分区，内框对应服务或数据库；标有 SQL 的箭头从 API 跨区指向 Postgres。",
    jsx: `<InfraMap
  zones={[
    <InfraZone name="应用区" nodes={[<InfraNode id="api" label="API" kind="service" />]} />,
    <InfraZone name="数据区" nodes={[<InfraNode id="db" label="Postgres" kind="database" />]} />,
  ]}
  links={[<InfraLink from="api" to="db" label="SQL" />]}
/>`,
  },
  {
    components: ["SequenceDiagram", "SeqParticipant", "SeqMessage", "SeqGroup", "SeqNote"],
    caption: "顶部两列是参与者。实线箭头查订单，虚线箭头返回状态码；`alt` 框分出两种结果，「查询结果为空」是 API 列上的注释。",
    jsx: `<SequenceDiagram
  participants={[<SeqParticipant id="client" label="客户端" />, <SeqParticipant id="api" label="API" />]}
  steps={[
    <SeqMessage from="client" to="api" label="查订单" />,
    <SeqGroup kind="alt" label="已找到" steps={[
      <SeqMessage from="api" to="client" label="200" style="return" />,
    ]} elseLabel="无记录" elseSteps={[
      <SeqNote over="api" text="查询结果为空" />,
      <SeqMessage from="api" to="client" label="404" style="return" />,
    ]} />,
  ]}
/>`,
  },
];

export function exampleSource({ jsx, state }: (typeof componentExamples)[number]): string {
  const expression = jsx.split("\n").map((line) => `    ${line}`).join("\n");
  const setup = state ? state.split("\n").map((line) => `  ${line}\n`).join("") : "";
  return `function App({ width }) {\n${setup}  return (\n${expression}\n  );\n}`;
}
