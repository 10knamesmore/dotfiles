# Stack

默认纵向排列子组件，间距为 `m`。`direction="row"` 用于并排比较；子组件宽度不一时，加 `wrap` 可让放不下的内容另起一行。

## 渲染效果（60 列）

```text
╭───────────────────╮ ╭──────────────╮
│ 等待队列          │ │ 处理中       │
│ 12 项             │ │ 4 项         │
│ 比上一分钟少 3 项 │ ╰──────────────╯
╰───────────────────╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Stack direction={width >= 50 ? "row" : "column"} gap="s">
      <Metric label="等待队列" value="12 项" delta="比上一分钟少 3 项" tone="good" />
      <Metric label="处理中" value="4 项" />
    </Stack>
  );
}
```

## 参数

- `children: Array<component>`（0–40 项）
- `direction?: "row" | "column"`
- `gap?: "none" | "xs" | "s" | "m" | "l" | "xl"`
- `wrap?: boolean`
