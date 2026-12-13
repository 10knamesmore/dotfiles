/** JSX expressions for component reference pages. Helpers share the example that places them in their parent's prop. */
export const componentExamples = [
  {
    components: ["Canvas"],
    caption:
      "点击一格翻转对应的位。第 0 位的权重为 1，点它会把 178 改成 179。悬停时显示该位的权重。少于 40 列时分两行显示，第 0 位在右下角。",
    state: `const [value, setValue] = React.useState(0b10110010);
const columns = width => width >= 40 ? 8 : 4;`,
    jsx: `<Stack gap="s">
  <Canvas height={width => 3 * (8 / columns(width))}
    onClick={id => setValue(v => v ^ (1 << Number(id)))}
    draw={c => {
      const cols = columns(c.width);
      const w = Math.min(7, Math.floor(c.width / cols));
      for (let i = 0; i < 8; i++) {
        const bit = 7 - i;
        const on = (value >> bit) & 1;
        const x = (i % cols) * w;
        const y = Math.floor(i / cols) * 3;
        c.rect(x, y, w, 3, on ? "accent" : "dim");
        c.text(x + Math.floor(w / 2), y + 1, String(on), on ? "success" : "muted");
        c.region(String(bit), { x, y, w, h: 3, hint: "权重 " + (1 << bit) });
      }
    }} />
  <Text>十进制：{value} · 0x{value.toString(16).toUpperCase().padStart(2, "0")}</Text>
  <Button onClick={() => setValue(0)}>清零</Button>
</Stack>`,
  },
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
    caption: "切换筛选条件后，复制按钮导出当前设置。只有「请分析」会把请求发到对话里。",
    state: `const [failed, setFailed] = React.useState(true);`,
    jsx: `<Stack gap="s">
  <Checkbox label="只看失败" checked={failed} onChange={setFailed} />
  <Stack direction="row" wrap gap="s">
    <Button copy={JSON.stringify({ failed }, null, 2)}>复制 JSON</Button>
    <Button send={failed ? "分析失败任务" : "分析全部任务"}>请分析</Button>
  </Stack>
</Stack>`,
  },
  {
    components: ["TextInput", "TextArea"],
    caption: "把 `^5` 改成 `^2`，匹配结果会随输入变化。也可以粘贴自己的日志，复制匹配的行。",
    state: `const [pattern, setPattern] = React.useState("^5");
const [log, setLog] = React.useState("200 /健康检查\\n503 /查询\\n500 /订单");
let matches = [], error;
try {
  const regex = new RegExp(pattern);
  matches = log.split("\\n").filter(line => regex.test(line));
} catch (e) { error = e.message; }`,
    jsx: `<Stack gap="none">
  <TextInput label="正则表达式" value={pattern} onChange={setPattern} maxLength={200} />
  <TextArea label="请求日志" value={log} onChange={setLog} />
  {error ? <Callout tone="warn" text={error} /> : <Stack gap="none">
    <Text>匹配 {matches.length} 行</Text>
    <Text>{matches.join("\\n").slice(0, 500)}</Text>
    <Button copy={matches.join("\\n")}>复制匹配行</Button>
  </Stack>}
</Stack>`,
  },
  {
    components: ["Viewport", "Scene", "Frame", "Level"],
    caption: "窄屏上下排列，宽屏并排。点「入口」或「应用」的标题放大该区，查看更多步骤。点 `Fit` 返回全景。",
    state: `const stacked = width < 96;
const h = stacked ? 20 : 26;`,
    jsx: `<Viewport>
  <Scene>
    <Frame id="cli" title="入口" x={0} y={0} w={60} h={h}>
      <Level><Text>读取 JSX</Text></Level>
      <Level minWidth={16} minHeight={10}>
        <Dag direction="TB" nodes={[<DagNode id="a" label="读取" />, <DagNode id="b" label="预览" />]}
          edges={[["a", "b"]]} />
      </Level>
      <Level minWidth={42} minHeight={20}>
        <Dag direction="TB"
          nodes={["文件", "标准输入", "内置示例", "生成预览", "输出文本", "输出诊断"]
            .map(id => <DagNode key={id} id={id} label={id} />)}
          edges={[["文件", "生成预览"], ["标准输入", "生成预览"], ["内置示例", "生成预览"],
            ["生成预览", "输出文本"], ["生成预览", "输出诊断"]]} />
      </Level>
    </Frame>
    <Frame id="app" title="应用" x={stacked ? 0 : 64} y={stacked ? h + 2 : 0} w={60} h={h}>
      <Level><Text>运行预览</Text></Level>
      <Level minWidth={31} minHeight={10}>
        <SequenceDiagram
          participants={[<SeqParticipant id="p" label="预览" />, <SeqParticipant id="a" label="应用" />]}
          steps={[
            <SeqMessage from="p" to="a" label="render" />,
            <SeqMessage from="p" to="a" label="dispose" />,
          ]} />
      </Level>
      <Level minWidth={44} minHeight={20}>
        <SequenceDiagram
          participants={[<SeqParticipant id="p" label="预览" />, <SeqParticipant id="a" label="应用" />]}
          steps={[
            <SeqMessage from="p" to="a" label="mount" />,
            <SeqMessage from="p" to="a" label="render" />,
            <SeqMessage from="a" to="p" label="组件树" style="return" />,
            <SeqMessage from="p" to="p" label="renderTree" />,
            <SeqMessage from="p" to="p" label="rowsToLines" />,
            <SeqMessage from="p" to="a" label="dispose" />,
          ]} />
      </Level>
    </Frame>
  </Scene>
</Viewport>`,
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
    components: ["Timeline"],
    caption: "「错误归一」与「边界测试」上下对齐。点击「开发与集成」，两条轨道上从位置 1 到 3 的四个节点变为实心。",
    jsx: `<Timeline axis="sequence"
  tracks={[{id:"decoder",label:"解码分支"}, {id:"main",label:"主线"}]}
  events={[
    {id:"api",track:"main",at:0,name:"接口定稿",tags:["v1.0"],meta:"13a8df2",summary:"固定读取约定"},
    {id:"decode",track:"decoder",at:1,name:"分块解码",tags:["feat"],meta:"6c42e17",summary:"支持增量输入"},
    {id:"bounds",track:"decoder",at:2,name:"边界测试",tags:["test"],meta:"75d0a86",summary:"覆盖跨块字符"},
    {id:"errors",track:"main",at:2,name:"错误归一",tags:["fix"],meta:"92b3e81",summary:"统一错误码"},
    {id:"merge",track:"main",at:3,name:"合入解码",tags:["merge"],meta:"af8c210",summary:"启用新解码器"},
    {id:"release",track:"main",at:4,name:"发布 1.1",tags:["v1.1"],meta:"d21c7fa",summary:"发布正式版本"},
  ]}
  links={[{from:"api",to:"decode"}, {from:"bounds",to:"merge"}]}
  ranges={[
    {label:"接口整理",from:0,to:2}, {label:"开发与集成",from:1,to:3}, {label:"发布验收",from:3,to:4},
  ]}
/>`,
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
    components: ["FileLink"],
    caption:
      "以 dotfiles 仓库为工作目录。点函数名或时序图的参与者看定义；点「创建资源」或「更新资源」的箭头，跳到各自的调用位置。",
    state: 'const file = "cli/dots/crates/dots/src/exec.rs";',
    jsx: `<Stack>
  <Text>由 <FileLink path={file} line={195}>execute_item</FileLink> 按操作类型选择分支。</Text>
  <Row>操作类型：<FileLink path="cli/dots/crates/dots-core/src/plan.rs" line={52}>PlanAction</FileLink></Row>
  <SequenceDiagram
    participants={[
      <SeqParticipant id="item" label="execute_item" />,
      <SeqParticipant id="desired" label="execute_desired" />,
    ]}
    steps={[
      <SeqGroup kind="alt" label="Create" steps={[
        <SeqMessage id="create" from="item" to="desired" label="创建资源" />,
      ]} elseLabel="Update" elseSteps={[
        <SeqMessage id="update" from="item" to="desired" label="更新资源" />,
      ]} />,
    ]}
    links={[
      <FileLink target="item" path={file} line={195} />,
      <FileLink target="desired" path={file} line={258} />,
      <FileLink target="create" path={file} line={215} />,
      <FileLink target="update" path={file} line={219} />,
    ]}
  />
  <Dag
    nodes={[<DagNode id="plan" label="PlanAction" />, <DagNode id="exec" label="execute_item" />]}
    edges={[["plan", "exec"]]}
    links={[
      <FileLink target="plan" path="cli/dots/crates/dots-core/src/plan.rs" line={52} />,
      <FileLink target="exec" path={file} line={195} />,
    ]}
  />
</Stack>`,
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
    caption:
      "顶部两列是参与者。实线箭头查订单，虚线箭头返回状态码；`alt` 框分出两种结果，「查询结果为空」是 API 列上的注释。",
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
  const expression = jsx
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
  const setup = state
    ? state
        .split("\n")
        .map((line) => `  ${line}\n`)
        .join("")
    : "";
  return `function App({ width }) {\n${setup}  return (\n${expression}\n  );\n}`;
}
