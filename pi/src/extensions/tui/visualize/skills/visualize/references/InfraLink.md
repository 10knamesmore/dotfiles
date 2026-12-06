# InfraLink

用 `from`、`to` 指定起点和终点的节点 ID。`label` 可标协议或数据，`style="dashed"` 将箭头画成虚线。

放入：[InfraMap] 的 `links`。

- `from: string`
- `to: string`
- `label?: string`
- `style?: "solid" | "dashed"`
- `color?: string`

```visualize
function App({ width }) {
  return (
    <InfraMap
      zones={[
        <InfraZone name="应用区" nodes={[<InfraNode id="api" label="API" kind="service" />]} />,
        <InfraZone name="数据区" nodes={[<InfraNode id="db" label="Postgres" kind="database" />]} />,
      ]}
      links={[<InfraLink from="api" to="db" label="SQL" />]}
    />
  );
}
```

[InfraMap]: InfraMap.md
