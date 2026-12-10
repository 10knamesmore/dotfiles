# Series

`category` 是图例里的系列名称。`values[i]` 对应图上的 `labels[i]`，数值个数要与标签数一致。

放入：[LineChart] 的 `series`、[AreaChart] 的 `series`、[RadarChart] 的 `series`。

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

- `category: string`
- `values: Array<number>`（0–200 项）
- `color?: string`

[LineChart]: LineChart.md
[AreaChart]: AreaChart.md
[RadarChart]: RadarChart.md
