# Callout

突出会影响读者判断的一条信息。正文用 `text` 传入；`tone` 决定提示的图标和颜色。

- `text: string`
- `tone?: "info" | "success" | "warn" | "error"`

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
