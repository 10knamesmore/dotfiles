# Tooltip

给图中的一个元素绑定提示。悬停显示 `hint`，点击可查看 `detail` 或 `code`。`target` 的写法见宿主组件页；同一组件最多 12 个 Tooltip，每个目标只能绑定一个。

放入：[Metric] 的 `tooltips`、[Table] 的 `tooltips`、[BarChart] 的 `tooltips`、[Image] 的 `tooltips`、[Dag] 的 `tooltips`、[Erd] 的 `tooltips`、[GeoMap] 的 `tooltips`、[LineChart] 的 `tooltips`、[AreaChart] 的 `tooltips`、[PieChart] 的 `tooltips`、[RadarChart] 的 `tooltips`、[InfraMap] 的 `tooltips`、[SequenceDiagram] 的 `tooltips`。

- `target: string`
- `hint?: string`
- `detail?: string`
- `code?: string`
- `language?: string`
- `tone?: "info" | "good" | "warn" | "bad"`
- `link?: string`
- `linkLabel?: string`

```visualize
function App({ width }) {
  return (
    <Table
      columns={["阶段", "耗时 (ms)"]}
      rows={[["解析", 12], ["查询", 83]]}
      tooltips={[<Tooltip target="cell:2.耗时 (ms)" hint="含等待连接的时间" />]}
    />
  );
}
```

[Metric]: Metric.md
[Table]: Table.md
[BarChart]: BarChart.md
[Image]: Image.md
[Dag]: Dag.md
[Erd]: Erd.md
[GeoMap]: GeoMap.md
[LineChart]: LineChart.md
[AreaChart]: AreaChart.md
[PieChart]: PieChart.md
[RadarChart]: RadarChart.md
[InfraMap]: InfraMap.md
[SequenceDiagram]: SequenceDiagram.md
