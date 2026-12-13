# TextArea

点击编辑多行文本，支持粘贴。Shift+Enter 换行，Enter 完成，Esc 恢复编辑前的值，Tab 或 Shift+Tab 切换输入框。`rows` 指正文预览行数（1–20，默认 3），`maxLength` 限制长度（1–30000，默认 30000，按 JS 字符串长度计算）。

## 渲染效果（60 列）

把 `^5` 改成 `^2`，匹配结果会随输入变化。也可以粘贴自己的日志，复制匹配的行。

```text
╭─ 正则表达式 ─────────────────────────────────────────edit╮
│ ^5                                                       │
╰──────────────────────────────────────────────────────────╯
╭─ 请求日志 ───────────────────────────────────────────edit╮
│ 200 /健康检查                                            │
│ 503 /查询                                                │
│ 500 /订单                                                │
╰──────────────────────────────────────────────────────────╯
匹配 2 行
503 /查询
500 /订单
-[复制匹配行]-
```

## JSX 示例

```visualize
function App({ width }) {
  const [pattern, setPattern] = React.useState("^5");
  const [log, setLog] = React.useState("200 /健康检查\n503 /查询\n500 /订单");
  let matches = [], error;
  try {
    const regex = new RegExp(pattern);
    matches = log.split("\n").filter(line => regex.test(line));
  } catch (e) { error = e.message; }
  return (
    <Stack gap="none">
      <TextInput label="正则表达式" value={pattern} onChange={setPattern} maxLength={200} />
      <TextArea label="请求日志" value={log} onChange={setLog} />
      {error ? <Callout tone="warn" text={error} /> : <Stack gap="none">
        <Text>匹配 {matches.length} 行</Text>
        <Text>{matches.join("\n").slice(0, 500)}</Text>
        <Button copy={matches.join("\n")}>复制匹配行</Button>
      </Stack>}
    </Stack>
  );
}
```

## 参数

- `label: string`
- `value: string`（最多 30000 字符）
- `onChange: (value: string) => void`
- `placeholder?: string`
- `maxLength?: number`
- `rows?: number`
