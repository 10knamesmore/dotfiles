# Collapsible

点击标题展开或折叠任意子组件。默认折叠，`defaultOpen` 在首次显示时展开；折叠保留子组件状态。

- `title: string`
- `children: Array<component>`（0–40 项）
- `defaultOpen?: boolean`

```visualize
function App({ width }) {
  return (
    <Collapsible title="失败的请求">
      <Table columns={["路径", "HTTP"]} rows={[["/search", 503], ["/upload", 504]]} />
    </Collapsible>
  );
}
```
