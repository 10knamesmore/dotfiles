# InfraZone

把一组节点放进带名称的分区，例如部署环境或网络区域。

放入：[InfraMap] 的 `zones`。

- `name: string`
- `nodes: Array<InfraNode>`（1–12 项）
- `tone?: "neutral" | "info" | "good" | "warn" | "bad"`

可搭配：[InfraNode]。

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
[InfraNode]: InfraNode.md
