# LineChart

沿等间距的分类轴比较多组数值。每个系列共用同一组标签。`natural` 平滑连接（默认），`linear` 用直线连接采样点，`step` 画阶梯。

## 渲染效果（60 列）

每条线对应图例中一个同色的系列。09:10 搜索升至 81 ms，详情仍在 30 ms。

```text
↑ P95 (ms)
100┤
   ┤                           ⢀
   ┤                     ⢀⣀⠤⠔⠒⠉⠉⠉⠑⠒⠤⠤⣀⣀
   ┤               ⣀⡠⠤⠒⠒⠉⠁             ⠉⠑⠒⠢⠤⣀⣀
 50┤         ⣀⡠⠤⠒⠊⠉                           ⠉⠉⠒⠢⠤⢄⣀
   ┤   ⣀⡠⠤⠒⠊⠉                                        ⠉⠉⠒⠢⠤⢄
   ┤⠒⠊⠉                 ⢀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⡀
   ┤⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠁                    ⠈⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉⠉
   ┤
  0┤
    └───────────────────────────────────────────────────────
     09:00                    09:10                    09:20
■ 搜索  ■ 详情
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <LineChart
      labels={["09:00", "09:10", "09:20"]}
      series={[
        <Series category="搜索" values={[35, 81, 42]} />,
        <Series category="详情" values={[28, 30, 29]} />,
      ]}
      yLabel="P95 (ms)" variant="linear"
    />
  );
}
```

## 参数

- `labels: Array<string>`（0–200 项）
- `series: Array<Series>`（1–8 项）
- `variant?: "linear" | "natural" | "step"`
- `xLabel?: string`
- `yLabel?: string`
- `height?: number`
- `tooltips?: Array<Tooltip>`

可搭配：[Series]、[Tooltip]。

`Tooltip.target`：填写横轴标签或 `series:系列名称`。

[Series]: Series.md
[Tooltip]: Tooltip.md
