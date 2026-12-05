# Tabs

在同一块中切换多个视图。先放能回答主要问题的标签，再将明细或其他视角放入后续标签。

- `children: Array<TabItem>`（1–12 项）

可搭配：[TabItem]。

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

[TabItem]: TabItem.md
