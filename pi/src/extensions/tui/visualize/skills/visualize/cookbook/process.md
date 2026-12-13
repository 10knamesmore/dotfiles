# 路径与状态：只突出发生变化的地方

## 缓存未命中时多了哪次调用？

两条示例路径都先查缓存。把命中和未命中分别画成两张图，读者得先对齐两套参与者和相同步骤。可以先把差异写在同一行：

```text
命中    API → 查缓存 → 返回
未命中  API → 查缓存 → 读数据库 → 返回
```

只问多了哪一步，这两行已经够用。还要辨认**谁发起了读库请求**，就把每个参与者固定在一列。用 `opt` 围住只在未命中时发生的消息，把共同的查询和缓存响应留在外面。窄屏保留三方和分支条件，先收掉编号、缩短消息。

```visualize
function App({ width }) {
  const compact = width < 50;
  return <SequenceDiagram numbered={!compact}
    title="仅未命中时由 API 读库"
    participants={[
      <SeqParticipant id="api" label="API" />,
      <SeqParticipant id="cache" label="缓存" />,
      <SeqParticipant id="db" label={compact ? "DB" : "数据库"} />,
    ]}
    steps={[
      <SeqMessage from="api" to="cache" label={compact ? "查询" : "查商品"} />,
      <SeqMessage from="cache" to="api" label={compact ? "结果" : "值或未命中"} style="return" />,
      <SeqGroup kind="opt" label="未命中" steps={[
        <SeqMessage from="api" to="db" label="读商品" />,
        <SeqMessage from="db" to="api" label="商品记录" style="return" />,
      ]} />,
    ]} />;
}
```

把包含条件的框遮住，剩下的消息应能独立解释命中路径。两条路径各有独立动作时用 `alt`，反复执行同一段用 `loop`。讲真实故障时可以给消息分配 ID，用 [FileLink] 指向调用处。想知道两次请求实际重叠了多久，用带时间戳的 [Timeline]；时序图里消息之间的空白不表示耗时。

## 二分查找遇到 3 为什么还向左找？

只画 `lo → mid → hi` 或列出每轮变量，读者很难判断第一次命中是否就是答案。给出含有重复值的有序数组，固定每个元素的位置。读者可以前后切换，观察已经确认的两端怎样向中间靠拢。

```visualize
function App() {
  const a = [1, 3, 3, 3, 5, 8];
  const target = 3;
  const steps = [];
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    steps.push({lo, hi, mid});
    if (a[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  steps.push({lo, hi, mid: null});
  const [step, setStep] = React.useState(0);
  const s = steps[step];
  const m = s.mid;
  const why = m === null ? `区间已空，左边界是下标 ${s.lo}。`
    : a[m] < target ? `a[${m}] = ${a[m]} < ${target}，令 lo = ${m + 1}。`
    : `a[${m}] = ${a[m]} ≥ ${target}，令 hi = ${m}，左边还可能有解。`;
  return <Stack gap="xs">
    <Text variant="heading">找第一个 ≥ {target} 的位置 · 下标从 0 开始</Text>
    <Canvas height={3} draw={c => {
      const cell = Math.min(6, Math.floor(c.width / a.length));
      a.forEach((value, i) => {
        const x = i * cell + Math.floor(cell / 2);
        const mark = i < s.lo ? "<" : i >= s.hi ? "≥" : "?";
        c.text(x, 0, String(i), "muted");
        c.text(x - 1, 1, i === m ? `[${value}]` : ` ${value} `, i === m ? "accent" : "text");
        c.text(x, 2, mark);
      });
    }} />
    <Text variant="muted">[ ] 本轮检查项 · ? 待定 · &lt; 和 ≥ 为已知关系</Text>
    <Text>{`待查 [${s.lo}, ${s.hi})。${why}`}</Text>
    <NumberStepper label="已完成的比较次数" value={step}
      min={0} max={steps.length - 1} onChange={setStep} />
  </Stack>;
}
```

第一次命中下标 3。按 `+` 后，它进入已知「≥」区域，边界仍可能等于 3。下一次命中下标 1，最终停在 1。回退时对照同一列检查每个元素的状态。

迁移到队列、内存或状态机时，先确定**位置代表什么**。讲环形缓冲区时固定物理槽位、移动读写指针；讲出队顺序时固定逻辑队首。把两种索引混用会让人以为元素被搬动。只保存当前步骤，用相同的状态推导图、解释和边界；输入可变时，重新计算步骤并让选择落在有效范围内。

[FileLink]: ../references/FileLink.md
[Timeline]: ../references/Timeline.md
