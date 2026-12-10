# Metric

展示一个指标及其变化。`value` 和 `delta` 都是字符串，可以带单位和比较基准；`tone` 控制变化量的颜色。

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

- `label: string`
- `value: string`
- `delta?: string`
- `tone?: "good" | "warn" | "bad" | "neutral"`
- `tooltips?: Array<Tooltip>`

可搭配：[Tooltip]。

`Tooltip.target`：填写指标的 `label`。

[Tooltip]: Tooltip.md
