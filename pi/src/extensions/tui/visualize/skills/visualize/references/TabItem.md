# TabItem

`label` 是标签栏里的名称；子元素是选中该标签后显示的内容。

放入：[Tabs] 的 `children`。

## 渲染效果（60 列）

```text
╭──────╮
│ 汇总 │  按状态
╯      ╰────────────────────────────────────────────────────
╭──────────────────────────────────────────────────────────╮
│ 任务                                                     │
│ 12 项                                                    │
╰──────────────────────────────────────────────────────────╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Tabs>
      <TabItem label="汇总"><Metric label="任务" value="12 项" /></TabItem>
      <TabItem label="按状态">
        <Table columns={["状态", "数量"]} rows={[["完成", 10], ["失败", 2]]} />
      </TabItem>
    </Tabs>
  );
}
```

## 参数

- `label: string`
- `children: Array<component>`（0–40 项）

[Tabs]: Tabs.md
