# Span

在 Text 的句子里给一段文字或数值着色，与周围文字一起折行。

放入：[Text] 的 `children`。

## 渲染效果（60 列）

缓存读取的柱子是青色，回源查询的柱子是紫色。句中的「回源查询」通过 `Span` 复用同一种紫色。

```text
  18ms     240ms
          ███████
          ███████
          ███████
          ███████
          ███████
          ███████
          ███████
 ▅▅▅▅▅▅▅  ███████
──────────────────
缓存读取 回源查询
只有回源查询超过了 200 ms。
```

## JSX 示例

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

## 参数

- `children: text`（最多 8000 字符）
- `color?: string`

[Text]: Text.md
