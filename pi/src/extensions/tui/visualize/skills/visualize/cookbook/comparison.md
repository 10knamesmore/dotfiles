# 数值比较：让读者直接看到差值

下面两问使用同一时间窗口的示例数据，单位为毫秒。搜索、详情、列表的 P50 分别为 18、32、24；P95 分别为 210、76、91。

## 哪个接口的典型请求很快，慢请求却最慢？

把 P50 和 P95 分两屏切换，读者得记住上一屏的值。把两张自动缩放的柱状图并排，也会让 32 ms 与 210 ms 看起来一样长：

```text
P50（各自取最大值）     P95（各自取最大值）
搜索 ████▌    18       搜索 ████████ 210
详情 ████████ 32       详情 ███       76
列表 ██████   24       列表 ███▌      91
```

把两个分位数排在同一行。按 P95 排序，把需要比较的差值直接算出来，读者就能同时看到两个极值都在搜索这一行。

```visualize
function App() {
  const data = [["搜索", 18, 210], ["详情", 32, 76], ["列表", 24, 91]];
  const rows = data.sort((a, b) => b[2] - a[2])
    .map(([name, p50, p95]) => [name, p50, p95, p95 - p50]);
  return <Stack gap="xs">
    <Text variant="heading">搜索的 P50 最低，P95 却最高</Text>
    <Text variant="muted">延迟 (ms) · 差值 = P95 − P50</Text>
    <Table columns={["接口", "P50", "P95", "差值"]} rows={rows} />
  </Stack>;
}
```

搜索的两个分位数相差 192 ms。这里没有单次请求的分段耗时，也没有原因信息，不能把差值说成某个环节额外花掉的时间。

## P95 超出预算多少？

现在读者关心的是相对预算的方向和距离。以预算为基准，画出带符号的差值。预算可以改，读者无需记住每根柱的原值。

```visualize
function App() {
  const data = [["搜索", 210], ["列表", 91], ["详情", 76]];
  const [budget, setBudget] = React.useState(100);
  const delta = data.map(([, ms]) => ms - budget);
  const count = delta.filter(d => d > 0).length;
  return <Stack gap="xs">
    <Text variant="heading">{`P95 超过 ${budget} ms：${count}/${data.length} 个接口`}</Text>
    <BarChart title="P95 − 预算 (ms) · 正值为超出"
      labels={data.map(([name]) => name)} values={delta}
      colors={delta.map(d => d > 0 ? "warning" : "muted")} />
    <NumberStepper label="预算 (ms)" value={budget} onChange={setBudget}
      min={80} max={220} step={10} />
    <Button onClick={() => setBudget(100)}>恢复 100 ms</Button>
  </Stack>;
}
```

100 ms 时，搜索高出 110 ms；到 210 ms 时，搜索刚好达标。检查临界点的文案和颜色是否都按 `>` 判断。柱长按当前差值范围缩放，只在同一画面内比较。若要观察改变预算时哪些对象跨过阈值，保持原值的柱长和顺序，只更新分类，见 [入口示例]。

## 用到其他数据时

- **有无自然顺序？** 时间、版本、处理阶段按业务顺序；找极值才按指标排序。对比两个方案时，两边共用一种顺序。
- **单位与分母相同吗？** 从 2% 到 3% 是增加 1 个百分点或相对增加 50%。原值为 0 时改报绝对变化。群组样本量不同，给出分母。
- **缺数据时会看成零吗？** 表格用「未采集」；画趋势时把缺口前后分开。没有可比数据时说明原因和筛选条件，保留恢复入口。
- **屏幕窄时怎么办？** 公共单位移到标题，保留对照列。数值标签仍被截断时，用表格提供原值。需要同尺度比较多个时间序列时，优先在一个 [LineChart] 中放多个 [Series]。

[入口示例]: ../SKILL.md
[LineChart]: ../references/LineChart.md
[Series]: ../references/Series.md
