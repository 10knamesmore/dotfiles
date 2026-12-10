# RadarChart

每个标签是一条轴，每组数据按相同的轴顺序传值。选用可在同一尺度上解读的指标，例如各科得分率。

## 渲染效果（60 列）

```text
                         语法题
                          ⡰⠁⡉⢆
                         ⡴⠁⢠⢦⠈⢦
                        ⡜ ⢠⢣⢦⢣ ⢣
                      ⢀⠞ ⢠⢣⠃⡑⡱⣣ ⠳⡀
                     ⢀⠎ ⢠⡣⠃ ⠄⠐⠜⢵⡀⠱⡀
                    ⢠⠃ ⢠⡳⠁  ⡂ ⠈⠌⢷⡀⠘⡄
                   ⡰⠃ ⢠⡿⠁ ⢀⠊⡡  ⠈⢂⠳⡀⠘⢆
                  ⡰⠁ ⢠⡟⠁ ⠠⠂ ⠄⠑⡀  ⠢⠙⡄⠈⢆
                 ⡜  ⢠⡟  ⡠⠁  ⠂ ⠐⠄  ⠡⠘⣆ ⢣
               ⢀⠜  ⢠⠟  ⡐ ⠄⠐ ⠁⠂⠠⠈⢄  ⠑⡘⢧⡀⠣⡀
              ⢀⠎  ⣰⠏ ⢀⠼⠠⠡⠠⠠⠠⠠⠠⠠⠨⠠⠢⡀ ⠐⠌⢷⡀⠱⡀
             ⢠⠋  ⣰⣏⣄⠁              ⠈⠠⠈⣌⢞⢄⠙⡄
            ⡠⠃ ⠄⠊⠉⠉⠉⠉⠉⠉⠉⠉⠛⠛⠛⠛⠓⠷⠷⠷⠷⠷⣓⣓⣓⣓⣛⠪⢢⠘⢄
           ⣰⣑⣈⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣀⣉⣉⣁⣊⣆
    写作题                                     阅读题




scale 0–100
■ 甲组得分率 (%)  ■ 乙组得分率 (%)
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <RadarChart
      labels={["语法题", "阅读题", "写作题"]}
      series={[
        <Series category="甲组得分率 (%)" values={[80, 72, 65]} />,
        <Series category="乙组得分率 (%)" values={[70, 85, 60]} />,
      ]}
    />
  );
}
```

## 参数

- `labels: Array<string>`（3–16 项）
- `series: Array<Series>`（1–8 项）
- `tooltips?: Array<Tooltip>`

可搭配：[Series]、[Tooltip]。

`Tooltip.target`：填写轴标签或 `series:系列名称`。

[Series]: Series.md
[Tooltip]: Tooltip.md
