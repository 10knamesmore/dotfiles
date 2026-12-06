# Theme

给子树中的颜色命名，或用 `palette` 指定图表循环使用的分类色。内层继承外层命名和色板，可单独覆盖。显式配色优先于色板。颜色值支持 `#RGB`、`#RRGGBB` 和 Pi 主题色：`accent`、`success`、`warning`、`error`、`syntaxKeyword`、`syntaxString`、`syntaxType`、`syntaxNumber`、`text`、`dim`、`muted`、`mdLink`、`syntaxFunction`、`syntaxComment`。

- `colors?: Record<string, string>`
- `palette?: Array<string>`（1–40 项）
- `children: Array<component>`（0–40 项）

```visualize
function App({ width }) {
  return (
    <Theme colors={{ cache: "#56b6c2", origin: "#c678dd" }} palette={["cache", "origin"]}>
      <BarChart labels={["缓存读取", "回源查询"]} values={[18, 240]} unit="ms" />
      <Text>只有<Span color="origin">回源查询</Span>超过了 200 ms。</Text>
    </Theme>
  );
}
```
