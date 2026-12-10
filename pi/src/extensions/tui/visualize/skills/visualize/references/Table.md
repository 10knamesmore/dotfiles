# Table

每行的单元格数与列数相同，值可以是字符串或数字。点列头排序，点单元格查看和复制原值，`copy CSV` 按当前显示顺序导出。排序后，Tooltip 的行号仍对应传给 `rows` 的原始顺序。

## 渲染效果（60 列）

「查询」的 83 旁有 `◆`。悬停在该单元格上会显示「含等待连接的时间」。

```text
-[copy CSV]-
┌──────┬───────────┐
│ 阶段 │ 耗时 (ms) │
├──────┼───────────┤
│ 解析 │        12 │
│ 查询 │        83◆│
└──────┴───────────┘
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Table
      columns={["阶段", "耗时 (ms)"]}
      rows={[["解析", 12], ["查询", 83]]}
      tooltips={[<Tooltip target="cell:2.耗时 (ms)" hint="含等待连接的时间" />]}
    />
  );
}
```

## 参数

- `columns: Array<string>`（0–16 项）
- `rows: Array<Array<string | number>>`（0–100 项）
- `tooltips?: Array<Tooltip>`

可搭配：[Tooltip]。

`Tooltip.target`：用 `row:N` 指定行、`col:列名` 指定列、`cell:N.列名` 指定单元格。原始行号从 1 开始。

[Tooltip]: Tooltip.md
