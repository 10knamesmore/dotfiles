# BarChart

比较一组数量。`labels[i]` 与 `values[i]` 一一对应，两个数组等长；`colors[i]` 指定该柱的颜色；`unit` 附在数值后，例如 `%` 或 `ms`。

## 渲染效果（60 列）

```text
构建耗时
 74s   16s
 ████
 ████
 ████
 ████
 ████
 ████
 ████  ▆▆▆▆
 ████  ████
────────────
 编译  链接
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <BarChart title="构建耗时" labels={["编译", "链接"]} values={[74, 16]} unit="s" />
  );
}
```

## 参数

- `labels: Array<string>`（0–40 项）
- `values: Array<number>`（0–40 项）
- `colors?: Array<string>`（0–40 项）
- `title?: string`
- `unit?: string`
- `tooltips?: Array<Tooltip>`

可搭配：[Tooltip]。

`Tooltip.target`：填写柱子对应的标签。

[Tooltip]: Tooltip.md
