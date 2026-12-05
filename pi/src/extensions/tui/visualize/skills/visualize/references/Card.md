# Card

将一组相关内容放进带边框的面板。`title` 显示在边框上，内部子组件纵向排列。

- `children: Array<component>`（0–40 项）
- `title?: string`

```visualize
function App({ width }) {
  return (
    <Card title="磁盘空间">
      <Metric label="可用空间" value="2 GiB" />
      <Callout tone="warn" text="本次导出预计需要 5 GiB。" />
    </Card>
  );
}
```
