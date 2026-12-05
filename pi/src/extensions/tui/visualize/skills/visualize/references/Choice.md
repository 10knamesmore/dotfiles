# Choice

点击选项会暂存答案；同一块内的问题共用 `Send answers`，由读者一次提交。`multiple` 允许多选，`other` 默认开启，允许自行填写。

- `question: string`（最多 200 字符）
- `options: Array<string>`（2–6 项）
- `hint?: string`
- `multiple?: boolean`
- `other?: boolean`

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
