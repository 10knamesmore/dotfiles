# InfraNode

表示分区里的一个节点。`id` 在整张图中唯一；`kind` 表示职责，`status` 表示服务状态，`detail` 可标端口或副本数。

放入：[InfraZone] 的 `nodes`。

- `id: string`
- `label: string`
- `kind?: "client" | "gateway" | "service" | "gpu" | "database" | "storage" | "queue" | "cloud"`
- `status?: "up" | "degraded" | "down" | "unknown"`
- `detail?: string`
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

[InfraZone]: InfraZone.md
