import { realpathSync } from "node:fs";
import { SAMPLE_PNG_DATA_URI } from "../data/sample-image.ts";
import { componentExamples, exampleSource } from "../../component-examples.ts";

export const samples = [
  {
    key: "input",
    title: "正则表达式 · 编辑与复制",
    source: exampleSource(componentExamples.find((e) => e.components.includes("TextInput"))!),
  },
  {
    key: "viewport",
    title: "预览流程 · 缩放与层级",
    source: exampleSource(componentExamples.find((e) => e.components.includes("Viewport"))!),
  },
  {
    key: "live",
    title: "日志尾部 · 暂停与跟随",
    source: `function Tail({ path }) {
  const [follow, setFollow] = React.useState(true);
  const { value, error, truncated } = useLog(path, { lines: 12, follow });
  return <Stack gap="none">
    <Checkbox label="跟随最新日志" checked={follow} onChange={setFollow} />
    {error && <Text color="warning">{error}</Text>}
    {truncated && <Text variant="muted">已省略较早的内容</Text>}
    <CodeBlock code={(value ?? []).map(s => s.slice(0, 500)).join("\\n")} />
  </Stack>;
}
function App() {
  const [path, setPath] = React.useState("");
  const [selected, setSelected] = React.useState("");
  return <Stack gap="s">
    <TextInput label="日志文件路径" placeholder="例如 build.log" value={path} onChange={setPath} />
    <Button onClick={() => setSelected(path)}>查看最近 12 行</Button>
    {selected && <Tail path={selected} />}
  </Stack>;
}`,
  },
  {
    key: "nvim",
    title: "visualize-preview · 随 Neovim 浏览源码",
    source: `function App({ width }) {
  const dir = ${JSON.stringify(realpathSync(new URL("../", import.meta.url)))};
  const cli = dir + "/cli.ts", preview = dir + "/preview.ts";
  const a = useFile(cli).split("\\n"), b = useFile(preview).split("\\n");
  function calls(lines, names) {
    let after = 0;
    return names.map(name => {
      const line = lines.findIndex((s, i) => i >= after && s.includes(name + "(")) + 1;
      if (!line) throw Error("没有找到调用：" + name);
      after = line;
      return { name, line };
    });
  }
  const entry = calls(a, ["readFileSync", "renderPreview", "console.log"]);
  const steps = calls(b, ["mount", "app.render", "app.dispose"]);
  const loc = useNvimLocation();
  const [follow, setFollow] = React.useState(false);
  const section = loc?.path === cli ? "cli" : loc?.path === preview ? "preview" : undefined;
  const color = (path, line) => {
    if (!loc || loc.modified || loc.path !== path) return undefined;
    const anchor = loc.selection?.anchor ?? loc.line;
    if (Math.min(anchor, loc.line) <= line && line <= Math.max(anchor, loc.line)) return "success";
  };
  const link = (path, call) => <FileLink key={call.name} target={call.name} path={path} line={call.line} />;
  const stacked = width < 110;
  const h = stacked ? 26 : 36;
  const graph = <Dag direction="TB" nodes={entry.map(c => <DagNode key={c.name} id={c.name} label={c.name} color={color(cli, c.line)} />)}
    edges={[["readFileSync", "renderPreview"], ["renderPreview", "console.log"]]} links={entry.map(c => link(cli, c))} />;
  const flow = <SequenceDiagram participants={[<SeqParticipant id="p" label="预览" />, <SeqParticipant id="a" label="应用" />]}
    steps={steps.map(c => <SeqMessage key={c.name} id={c.name} from="p" to="a" label={c.name} color={color(preview, c.line)} />)}
    links={steps.map(c => link(preview, c))} />;
  return <Stack gap="s">
    <Row>打开 <FileLink path={cli} line={entry[1].line}>cli.ts</FileLink> 或 <FileLink path={preview} line={steps[1].line}>preview.ts</FileLink></Row>
    <Text>{!loc ? "Neovim 未配对" : loc.path + ":" + loc.line + (loc.modified ? " · 未保存，仅标记文件" : "")}</Text>
    <Checkbox label="跟随 Neovim" checked={follow} onChange={setFollow} />
    <Viewport follow={follow ? section : undefined}>
      <Scene>
        <Frame id="cli" title="命令入口" active={section === "cli"} x={0} y={0} w={72} h={h}>
          <Level><Text>读取 JSX → 预览 → 输出</Text></Level>
          <Level minWidth={22} minHeight={15}>{graph}</Level>
          <Level minWidth={40} minHeight={19}>
            {graph}
            <Text variant="code">{a[entry[1].line - 1].trim()}</Text>
          </Level>
          <Level minWidth={64} minHeight={28}>
            {graph}
            <CodeBlock language="ts" title={"cli.ts · L" + (entry[0].line - 2)}
              code={a.slice(entry[0].line - 3, entry[2].line + 2).join("\\n")} />
          </Level>
        </Frame>
        <Frame id="preview" title="应用生命周期" active={section === "preview"}
          x={stacked ? 0 : 76} y={stacked ? h + 2 : 0} w={72} h={h}>
          <Level><Text>创建应用 → 渲染 → 释放</Text></Level>
          <Level minWidth={35} minHeight={12}>{flow}</Level>
          <Level minWidth={38} minHeight={19}>
            {flow}
            {steps.map(c => <Text key={c.name} variant="code" color={color(preview, c.line)}>{b[c.line - 1].trim()}</Text>)}
          </Level>
          <Level minWidth={66} minHeight={33}>
            {flow}
            <CodeBlock language="ts" title={"preview.ts · L" + steps[0].line}
              code={b.slice(steps[0].line - 1, steps[2].line + 1).join("\\n")} />
          </Level>
        </Frame>
      </Scene>
    </Viewport>
  </Stack>;
}`,
  },
  {
    key: "canvas-bits",
    title: "八位二进制编辑器",
    source: exampleSource(componentExamples.find((e) => e.components.includes("Canvas"))!),
  },
  {
    key: "canvas-line",
    title: "拖动绘制线段",
    source: `function App() {
  const [line, setLine] = React.useState(null);
  const [hover, setHover] = React.useState(null);
  const point = p => "(" + p.x + ", " + p.y + ")";
  return <Card title="拖动绘制线段">
    <Canvas height={w => Math.min(10, Math.ceil(w / 5))}
      onHover={setHover}
      onClick={(_, p) => setLine(p ? { start: p, current: p } : null)}
      onDrag={event => setLine(event.phase === "cancel" ? null : event)}
      draw={c => {
        const d = c.dots;
        d.rect(0, 0, d.width, d.height, hover ? "accent" : "dim");
        c.region("画布", { x: 0, y: 0, w: c.width, h: c.height });
        if (!line) return;
        const { start, current } = line;
        d.line(start.x * 2, start.y * 4, current.x * 2, current.y * 4, "success");
        c.set(start.x, start.y, "●", "accent");
        c.set(current.x, current.y, "●", "success");
      }} />
    <Text>{line ? point(line.start) + " → " + point(line.current)
      : hover ? "按住左键拖动" : "在 fullscreen 中单击定位或拖动连线"}</Text>
    <Button onClick={() => setLine(null)}>清除</Button>
  </Card>;
}`,
  },
  {
    key: "timeline-branches",
    title: "解码分支与发布区间",
    source: exampleSource(componentExamples.find((e) => e.components.includes("Timeline"))!),
  },
  {
    key: "timeline-batches",
    title: "六轨批次追踪 · 864 个事件",
    source: `function App() {
  const [metric, setMetric] = React.useState("处理行数");
  const start = Date.UTC(2026, 0, 1, 6);
  const time = slot => start + slot * 300000;
  const lanes = [["采集",0],["清洗",1],["事实聚合",2],["维度关联",2],["质量校验",3],["快照发布",4]];
  const events = Array.from({length:144}, (_, i) => {
    const group = "B" + String(i + 1).padStart(3, "0");
    const subject = ["订单","支付","退款","运单"][i % 4];
    const rows = 8000 + ((i + 1) * 173) % 7001;
    const duplicates = i === 72 ? 3 : 0;
    return lanes.map(([track, lag]) => {
      const value = lag === 4 ? rows - duplicates : rows;
      return {
        id: group + ":" + track, track, at: time(i + lag), name: subject + track, group, value,
        tags: [i >= 70 && i <= 75 ? "补录" : "实时"], meta: group,
        summary: lag === 3 && duplicates ? "去重 3 行" : value + " 行",
      };
    });
  }).flat();
  const scale = metric === "处理行数" ? {metric:"sum", unit:"行", thresholds:[10000,12000,14000]} : {metric:"count"};
  return <Stack gap="none">
    <RadioGroup label="总览点高" options={["处理行数","事件数"]} value={metric} onChange={setMetric} />
    <Timeline title="数仓批次 · 06:00–18:15 UTC" axis="time" view="both"
      overview={{...scale, categories:[{tag:"补录",color:"warning"}, {tag:"实时",color:"accent"}]}}
      tracks={lanes.map(([id]) => ({id,label:id}))} events={events}
      ranges={[{label:"历史补录",from:time(70),to:time(75)}, {label:"抽检窗口",from:time(73),to:time(78),track:"质量校验"}]} />
  </Stack>;
}`,
  },
  {
    key: "theme",
    title: "图表和文字共享颜色",
    source: `function App() { return (${componentExamples.find((e) => e.components.includes("Theme"))!.jsx}); }`,
  },
  {
    key: "counter",
    title: "Local state and terminal width",
    source: `function Counter() {
  const [count, setCount] = React.useState(0);
  return <Button onClick={() => setCount(n => n + 1)}>Count: {count}</Button>;
}
function App({ width }) {
  return <Stack><Row>Width: {width}</Row><Counter /></Stack>;
}`,
  },
  {
    key: "controls",
    title: "Filter requests with local controls",
    source: `function App() {
  const [service, setService] = React.useState("All");
  const [failed, setFailed] = React.useState(false);
  const [threshold, setThreshold] = React.useState(0);
  const requests = [["API", 200, 42], ["API", 503, 320], ["Worker", 200, 160], ["Worker", 504, 610]];
  const rows = requests.filter(([s, code, ms]) =>
    (service === "All" || service === s) && (!failed || code >= 400) && ms >= threshold);
  return <Stack gap="s">
    <RadioGroup label="Service" options={["All", "API", "Worker"]} value={service} onChange={setService} />
    <Checkbox label="Failed only" checked={failed} onChange={setFailed} />
    <NumberStepper label="Minimum duration (ms)" min={0} max={600} step={50} value={threshold} onChange={setThreshold} />
    <Slider label="Threshold (ms)" min={0} max={600} step={50} value={threshold} onChange={setThreshold} />
    <Collapsible title={\`Requests (\${rows.length})\`} defaultOpen>
      {rows.length ? <Table columns={["Service", "HTTP", "ms"]} rows={rows} /> : <Text>No matching requests</Text>}
    </Collapsible>
  </Stack>;
}`,
  },
  {
    key: "dashboard",
    title: "Stack, Text, Metric, Card, BarChart, Button",
    source: `function App() {
  return (
    <Stack>
      <Text variant="title">Cluster status</Text>
      <Stack direction="row">
        <Metric label="GPU util" value="87%" delta="+4% vs 1h ago" tone="warn" />
        <Metric label="Nodes up" value="4 / 4" delta="all healthy" tone="good" />
        <Metric label="Queue" value="12" delta="-3" tone="good" />
      </Stack>
      <Card title="Load by node">
        <BarChart labels={["spark-1", "spark-2", "spark-3", "spark-4"]} values={[91, 84, 77, 62]} unit="%" />
      </Card>
      <Button send="Show the 10 slowest vLLM requests from the last hour">Show slowest requests</Button>
    </Stack>
  );
}`,
  },
  {
    key: "text",
    title: "Text variants and Callout tones",
    source: `function App() {
  return (
    <Stack direction="column" gap="s">
      <Text variant="title">Title text</Text>
      <Text variant="heading">Heading text</Text>
      <Text>
        Body text is the default and wraps to the available width, so a long sentence flows onto the next line
        instead of running off the edge.
      </Text>
      <Text variant="muted">Muted text for secondary notes</Text>
      <Text variant="code">code_variant(42)</Text>
      <Callout text="Heads up: this is an info callout." tone="info" />
      <Callout text="Deploy finished without errors." tone="success" />
      <Callout text="Disk usage is above 80% on spark-3." tone="warn" />
      <Callout text="Health check failed twice in a row." tone="error" />
    </Stack>
  );
}`,
  },
  {
    key: "table",
    title: "Table (numbers right-aligned) with tooltips",
    source: `function App() {
  return (
    <Stack>
      <Table
        columns={["Node", "State", "GPU %", "Uptime"]}
        rows={[
          ["spark-1", "serving", 91, "12 d"],
          ["spark-2", "serving", 84, "12 d"],
          ["spark-3", "draining", 77, "3 d"],
          ["spark-4", "serving", 62, "12 d"],
        ]}
        tooltips={[
          <Tooltip
            target="row:3"
            hint="Rebooted 21 Oct after a driver update"
            detail={"The node was drained first, then rebooted.\\n\\n- queue paused\\n- 3 requests migrated"}
            code="sudo systemctl restart vllm"
            language="bash"
            tone="warn"
          />,
          <Tooltip target="col:GPU %" hint="Average over the last 5 minutes" />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "tabs",
    title: "Tabs",
    source: `function App() {
  return (
    <Stack>
      <Tabs>
        <TabItem label="Overview">
          <Stack direction="row">
            <Metric label="Nodes up" value="4 / 4" delta="all healthy" tone="good" />
            <Metric label="Queue" value="12" delta="-3" tone="good" />
          </Stack>
        </TabItem>
        <TabItem label="Nodes">
          <Table
            columns={["Node", "State"]}
            rows={[
              ["spark-1", "serving"],
              ["spark-2", "serving"],
            ]}
          />
        </TabItem>
        <TabItem label="Notes">
          <Callout text="spark-3 was rebooted on 21 Oct." tone="info" />
        </TabItem>
      </Tabs>
    </Stack>
  );
}`,
  },
  {
    key: "interactive",
    title: "Button, Choice, Faq",
    source: `function App() {
  return (
    <Stack>
      <Stack direction="row">
        <Button send="Restart the vllm service on dgx-spark-1">Restart vllm</Button>
        <Button>Drain node</Button>
      </Stack>
      <Choice
        question="Which model should serve chat?"
        options={["qwen3-32b", "llama-3.3-70b", "gemma-3-27b"]}
        hint="I will use it for the next request"
      />
      <Faq firstOpen>
        <FaqItem
          question="What does draining do?"
          answer={
            "It stops **new** requests and lets running ones finish.\\n\\n1. queue pauses\\n2. in-flight requests complete\\n3. node is marked *drained*"
          }
        />
        <FaqItem
          question="How do I undo it?"
          answer="Run \`uncordon\` on the node: it rejoins the pool immediately."
        />
        <FaqItem
          question="Why did spark-3 reboot?"
          answer="A driver update needed it. See the [runbook](https://example.com/runbook)."
        />
      </Faq>
    </Stack>
  );
}`,
  },
  {
    key: "choice-card",
    title: "Choice: several questions, one Send",
    source: `function App() {
  return (
    <Stack>
      <Card title="Before I restart">
        <Choice question="Which node should I restart first?" options={["web-1", "web-2"]} />
        <Choice question="Which checks should I run?" options={["Disk", "Memory", "Network"]} multiple />
        <Choice question="Clear the cache on db?" options={["Yes", "No"]} other={false} />
      </Card>
    </Stack>
  );
}`,
  },
  {
    key: "markdown",
    title: "Markdown and CodeBlock",
    source: `function App() {
  return (
    <Stack>
      <Markdown
        text={
          "# Release notes\\n\\nThis release adds **streaming**, *better* retries and \`--fast\` mode.\\n\\n- faster cold start\\n- fewer 5xx errors\\n  - nested item\\n\\n> Upgrade during a quiet window.\\n\\n| Model | Tokens/s |\\n|---|---|\\n| qwen3 | 82 |\\n| llama | 41 |\\n\\n---\\nSee [docs](https://example.com)."
        }
      />
      <CodeBlock
        code={
          'def serve(model, port=8000):\\n    # start the server\\n    cfg = {"model": model, "port": port}\\n    for i in range(3):\\n        print(f"attempt {i}", cfg)\\n    return True'
        }
        language="python"
        title="serve.py"
      />
    </Stack>
  );
}`,
  },
  {
    key: "code-langs",
    title: "CodeBlock: js, sql, yaml, json, bash, go, rust",
    source: `function App() {
  return (
    <Stack direction="column" gap="s">
      <CodeBlock
        code={'const res = await fetch(url, { method: "POST" });\\nconsole.log(res.status); // 200'}
        language="js"
      />
      <CodeBlock
        code={"SELECT id, count(*) AS n\\nFROM jobs WHERE status = 'done' -- finished\\nGROUP BY id LIMIT 10;"}
        language="sql"
      />
      <CodeBlock code={"server:\\n  port: 8080\\n  tls: true # enabled"} language="yaml" />
      <CodeBlock code={'{"name": "vllm", "gpus": 8, "ok": true}'} language="json" />
      <CodeBlock code={"for f in *.log; do\\n  echo $f | grep -c ERROR\\ndone"} language="bash" />
      <CodeBlock code={'func main() {\\n\\tfmt.Println("hi", 42)\\n}'} language="go" />
      <CodeBlock
        code={'fn main() {\\n    let x: i32 = 42; // answer\\n    println!("{}", x);\\n}'}
        language="rust"
      />
    </Stack>
  );
}`,
  },
  {
    key: "line",
    title: "LineChart (natural, linear, step)",
    source: `function App() {
  return (
    <Stack>
      <LineChart
        labels={["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]}
        series={[
          <Series category="api" values={[12, 19, 15, 25, 32, 28, 35]} />,
          <Series category="worker" values={[8, 11, 14, 12, 18, 22, 20]} />,
        ]}
        variant="natural"
        xLabel="day"
        yLabel="requests (k)"
        tooltips={[
          <Tooltip
            target="Thu"
            hint="Release v2.3 went out at 14:00"
            detail={
              "Traffic jumped 60% after the release. The worker queue grew too, but drained by Friday.\\n\\n- cache warm-up took 20 minutes\\n- two retries logged"
            }
            code="kubectl rollout history deploy/api"
            language="bash"
            tone="warn"
          />,
          <Tooltip target="Sun" hint="Weekend peak: a batch import" />,
          <Tooltip target="series:worker" hint="Background jobs: indexing and emails" />,
        ]}
      />
      <LineChart
        labels={["Mon", "Tue", "Wed", "Thu", "Fri"]}
        series={[<Series category="errors" values={[3, 7, 4, 9, 5]} />]}
        variant="linear"
      />
      <LineChart
        labels={["Mon", "Tue", "Wed", "Thu", "Fri"]}
        series={[<Series category="errors" values={[3, 7, 4, 9, 5]} />]}
        variant="step"
      />
    </Stack>
  );
}`,
  },
  {
    key: "area",
    title: "AreaChart (stacked)",
    source: `function App() {
  return (
    <Stack>
      <AreaChart
        labels={["00:00", "04:00", "08:00", "12:00", "16:00", "20:00"]}
        series={[
          <Series category="qwen3" values={[10, 14, 30, 42, 38, 20]} />,
          <Series category="llama" values={[5, 8, 15, 22, 18, 9]} />,
          <Series category="gemma" values={[2, 3, 8, 10, 9, 4]} />,
        ]}
        variant="natural"
        yLabel="tokens/min"
        tooltips={[
          <Tooltip
            target="12:00"
            hint="Lunch peak"
            detail="All three models peak together at midday. qwen3 alone is over half of the tokens."
            tone="info"
          />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "pie",
    title: "PieChart (pie, donut, semi-circular)",
    source: `function App() {
  return (
    <Stack>
      <PieChart
        labels={["qwen3-32b", "llama-3.3-70b", "gemma-3-27b", "embeddings", "free"]}
        values={[38, 52, 18, 6, 14]}
        tooltips={[
          <Tooltip
            target="llama-3.3-70b"
            hint="Biggest tenant: the support bot"
            detail="Serves 41% of the cluster's memory. Pinned to spark-2 and spark-3 with tensor parallelism."
            code="vllm serve llama-3.3-70b --tensor-parallel-size 2"
            language="bash"
            tone="info"
          />,
          <Tooltip target="free" hint="About one more 14 GB model fits" tone="good" />,
          <Tooltip target="embeddings" hint="Small but always loaded" />,
        ]}
      />
      <Stack direction="row">
        <PieChart labels={["a", "b", "c"]} values={[5, 3, 2]} variant="donut" />
        <PieChart labels={["x", "y", "z"]} values={[4, 3, 1]} variant="pie" appearance="semiCircular" />
      </Stack>
    </Stack>
  );
}`,
  },
  {
    key: "radar",
    title: "RadarChart",
    source: `function App() {
  return (
    <Stack>
      <RadarChart
        labels={["Speed", "Cost", "Quality", "Context", "Tools"]}
        series={[
          <Series category="qwen3" values={[80, 90, 70, 60, 85]} />,
          <Series category="llama" values={[55, 60, 88, 90, 70]} />,
        ]}
        tooltips={[
          <Tooltip target="Cost" hint="Higher is cheaper per million tokens" />,
          <Tooltip
            target="series:llama"
            hint="llama-3.3-70b, 4-bit"
            detail="Best quality and context of the two, at the price of speed."
            tone="warn"
          />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "geo",
    title: "GeoMap with a link and tooltips",
    source: `function App() {
  return (
    <Stack>
      <GeoMap
        points={[
          <GeoPoint label="Tokyo" lat={35.68} lon={139.69} tone="good" />,
          <GeoPoint label="San Francisco" lat={37.77} lon={-122.42} tone="info" />,
          <GeoPoint label="Frankfurt" lat={50.11} lon={8.68} tone="warn" />,
          <GeoPoint label="Sydney" lat={-33.87} lon={151.21} />,
        ]}
        links={[["Tokyo", "Frankfurt"]]}
        title="Regions"
        tooltips={[
          <Tooltip target="Tokyo" hint="Primary region" detail="Serves APAC traffic. Failover is Sydney." />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "dag",
    title: "Dag with statuses and a tooltip",
    source: `function App() {
  return (
    <Stack>
      <Dag
        nodes={[
          <DagNode id="build" label="Build image" status="done" />,
          <DagNode id="unit" label="Unit tests" status="done" />,
          <DagNode id="lint" label="Lint" status="failed" />,
          <DagNode id="bench" label="Benchmark" status="running" />,
          <DagNode id="package" label="Package" status="skipped" />,
          <DagNode id="deploy" label="Deploy" status="pending" />,
        ]}
        edges={[
          ["build", "unit"],
          ["build", "lint"],
          ["build", "bench"],
          ["unit", "package"],
          ["lint", "package"],
          ["bench", "deploy"],
        ]}
        title="CI run"
        tooltips={[
          <Tooltip
            target="lint"
            hint="2 rules failed"
            detail="ruff reported two violations in src/api."
            code="ruff check src/"
            language="bash"
            tone="bad"
          />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "erd",
    title: "Erd with a column tooltip",
    source: `function App() {
  return (
    <Stack>
      <Erd
        entities={[
          <Entity name="users" fields={["id uuid PK", "email text UNIQUE", "created_at timestamptz"]} />,
          <Entity name="projects" fields={["id uuid PK", "owner_id uuid FK", "name text"]} />,
          <Entity name="jobs" fields={["id uuid PK", "project_id uuid FK", "status text"]} />,
        ]}
        relations={[
          <Relation from="users" to="projects" kind="1:N" label="owns" />,
          <Relation from="projects" to="jobs" kind="1:N" label="runs" />,
        ]}
        title="Job queue schema"
        tooltips={[<Tooltip target="jobs.status" hint="queued | running | done | failed" />]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "infra",
    title: "InfraMap",
    source: `function App() {
  return (
    <Stack>
      <InfraMap
        zones={[
          <InfraZone
            name="Edge"
            nodes={[
              <InfraNode id="lb" label="Load balancer" kind="gateway" status="up" detail="HTTPS :443" />,
              <InfraNode id="cdn" label="CDN" kind="cloud" status="up" />,
            ]}
            tone="info"
          />,
          <InfraZone
            name="Application"
            nodes={[
              <InfraNode id="api" label="API" kind="service" status="up" detail="REST" />,
              <InfraNode
                id="worker"
                label="Worker"
                kind="service"
                status="degraded"
                detail="2 of 3 running"
              />,
            ]}
          />,
          <InfraZone
            name="Data"
            nodes={[
              <InfraNode id="db" label="Postgres" kind="database" status="up" />,
              <InfraNode id="cache" label="Redis" kind="database" status="up" />,
            ]}
            tone="good"
          />,
        ]}
        links={[
          <InfraLink from="cdn" to="lb" label="cache miss" />,
          <InfraLink from="lb" to="api" label="HTTP" />,
          <InfraLink from="api" to="db" label="SQL" />,
          <InfraLink from="api" to="cache" label="get / set" style="dashed" />,
        ]}
        title="Web platform"
        tooltips={[
          <Tooltip
            target="worker"
            hint="One replica is down"
            detail="2 of 3 workers are running."
            code="kubectl get pods -l app=worker"
            language="bash"
            tone="warn"
          />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "sequence",
    title: "SequenceDiagram with alt/else, note, self-call",
    source: `function App() {
  return (
    <Stack>
      <SequenceDiagram
        participants={[
          <SeqParticipant id="user" label="User" kind="actor" />,
          <SeqParticipant id="api" label="API" kind="service" />,
          <SeqParticipant id="cache" label="Cache" kind="database" />,
          <SeqParticipant id="db" label="Postgres" kind="database" />,
        ]}
        steps={[
          <SeqMessage from="user" to="api" label="GET /item/42" style="sync" id="req" />,
          <SeqGroup
            kind="alt"
            label="cache hit?"
            steps={[
              <SeqMessage from="api" to="cache" label="get item:42" />,
              <SeqMessage from="cache" to="api" label="item" style="return" />,
            ]}
            elseSteps={[
              <SeqMessage from="api" to="db" label="SELECT * FROM items" />,
              <SeqNote over="db" text="slow path: about 40 ms" />,
              <SeqMessage from="db" to="api" label="row" style="return" />,
            ]}
            elseLabel="miss"
          />,
          <SeqMessage from="api" to="api" label="serialize" />,
          <SeqMessage from="api" to="user" label="200 OK" style="return" />,
        ]}
        title="Cache lookup"
        numbered
        tooltips={[
          <Tooltip
            target="req"
            hint="The entry point"
            detail="Authenticated by the gateway before it reaches the API."
          />,
        ]}
      />
    </Stack>
  );
}`,
  },
  {
    key: "markdown-image",
    title: "Markdown with a picture on a line of its own",
    source: `function App() {
  return (
    <Stack>
      <Markdown
        text={
          '## A picture in the text\\n\\nThe line below is only an image: it is drawn by the terminal, between the paragraphs.\\n\\n![Sunset over the ridge](${SAMPLE_PNG_DATA_URI} "Generated test picture")\\n\\nText continues underneath, and a path with spaces goes in angle brackets.'
        }
      />
    </Stack>
  );
}`,
  },
  {
    key: "image",
    title: "Image (a real picture where the terminal can show one) with a tooltip",
    source: `function App() {
  return (
    <Stack>
      <Image
        src="${SAMPLE_PNG_DATA_URI}"
        alt="Sunset over the ridge"
        caption="Generated test picture, 192x108"
        tooltips={[
          <Tooltip
            target="image"
            hint="Test picture, drawn by the extension"
            detail="Pictures use the terminal's image protocol (Kitty, Ghostty, WezTerm, Warp, herdr). Other terminals get a labelled frame with the file details."
            tone="info"
          />,
        ]}
      />
    </Stack>
  );
}`,
  },
];
