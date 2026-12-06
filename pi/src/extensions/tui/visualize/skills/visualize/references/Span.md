# Span

在 Text 的句子里给一段文字或数值着色，与周围文字一起折行。

放入：[Text] 的 `children`。

- `children: text`（最多 8000 字符）
- `color?: string`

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

[Text]: Text.md
