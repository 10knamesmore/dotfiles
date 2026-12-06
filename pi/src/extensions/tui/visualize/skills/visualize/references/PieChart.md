# PieChart

展示同一个整体的构成，最多 8 项。传入原始非负数值，每个值对应一个标签，图表根据总和计算占比。`colors[i]` 对应输入顺序中的第 i 项，扇区和图例使用同色。

- `labels: Array<string>`
- `values: Array<number>`
- `variant?: "pie" | "donut"`
- `colors?: Array<string>`（0–40 项）
- `appearance?: "circular" | "semiCircular"`
- `tooltips?: Array<Tooltip>`

可搭配：[Tooltip]。

`Tooltip.target`：填写扇区对应的标签。

```visualize
function App({ width }) {
  return (
    <PieChart labels={["已用", "空闲"]} values={[48, 16]} variant="donut" />
  );
}
```

[Tooltip]: Tooltip.md
