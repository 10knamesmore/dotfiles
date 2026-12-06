/** JSX expressions for component reference pages. Helpers share the example that places them in their parent's prop. */
export const componentExamples = [
  {
    components: ["Theme", "Span"],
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
    components: ["Row", "Text", "Button"],
    jsx: `<Row>
  <Text>有 2 个任务失败。 </Text>
  <Button send="列出这两个失败任务的错误信息">查看错误</Button>
</Row>`,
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
    jsx: `<Collapsible title="失败的请求">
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
    jsx: `<Image src="profile.png" alt="请求耗时的火焰图" caption="搜索请求：解析与查询阶段" />`,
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
