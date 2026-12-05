# AreaChart

按 `series` 顺序堆叠填充面积，顶部轮廓是各项之和。适用于同单位、可相加的量，例如每天来自不同渠道的订单数。

- `labels: Array<string>`（0–200 项）
- `series: Array<Series>`（1–8 项）
- `variant?: "linear" | "natural" | "step"`
- `xLabel?: string`
- `yLabel?: string`
- `height?: number`
- `tooltips?: Array<Tooltip>`

可搭配：[Series]、[Tooltip]。

`Tooltip.target`：填写横轴标签或 `series:系列名称`。

```visualize
function App({ width }) {
  return (
    <AreaChart
      labels={["周一", "周二", "周三"]}
      series={[
        <Series category="网页" values={[20, 32, 30]} />,
        <Series category="移动端" values={[12, 15, 21]} />,
      ]}
      yLabel="订单数" variant="linear"
    />
  );
}
```

[Series]: Series.md
[Tooltip]: Tooltip.md
