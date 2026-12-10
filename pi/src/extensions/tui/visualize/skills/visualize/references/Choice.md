# Choice

点击选项会暂存答案；同一块内的问题共用 `Send answers`，由读者一次提交。`multiple` 允许多选，`other` 默认开启，允许自行填写。

## 渲染效果（60 列）

```text
-[copy CSV]-
┌──────┬──────────┬────────────┐
│ 方案 │ 保留天数 │ 容量 (GiB) │
├──────┼──────────┼────────────┤
│ A    │        7 │         12 │
│ B    │       30 │         48 │
└──────┴──────────┴────────────┘

采用哪种备份方案？
Choose one
○ A：保留 7 天
○ B：保留 30 天
○ Other...

0 of 1 answered  -[Send answers]-  -[Clear]-
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Stack>
      <Table columns={["方案", "保留天数", "容量 (GiB)"]} rows={[["A", 7, 12], ["B", 30, 48]]} />
      <Choice question="采用哪种备份方案？" options={["A：保留 7 天", "B：保留 30 天"]} />
    </Stack>
  );
}
```

## 参数

- `question: string`（最多 200 字符）
- `options: Array<string>`（2–6 项）
- `hint?: string`
- `multiple?: boolean`
- `other?: boolean`
