# Collapsible

点击标题展开或折叠任意子组件。默认折叠，`defaultOpen` 在首次显示时展开；折叠保留子组件状态。

## 渲染效果（60 列）

点「失败的请求」收起表格后，只留一行 `▸ 失败的请求`。

```text
▾ 失败的请求
  -[copy CSV]-
  ┌─────────┬──────┐
  │ 路径    │ HTTP │
  ├─────────┼──────┤
  │ /search │  503 │
  │ /upload │  504 │
  └─────────┴──────┘
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Collapsible title="失败的请求" defaultOpen>
      <Table columns={["路径", "HTTP"]} rows={[["/search", 503], ["/upload", 504]]} />
    </Collapsible>
  );
}
```

## 参数

- `title: string`
- `children: Array<component>`（0–40 项）
- `defaultOpen?: boolean`
