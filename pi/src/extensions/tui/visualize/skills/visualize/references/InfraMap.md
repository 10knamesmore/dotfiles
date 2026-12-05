# InfraMap

按分区画节点和连接，整张图最多 30 个节点。`LR` 横向排列分区（默认），`TB` 纵向排列。

- `zones: Array<InfraZone>`（1–8 项）
- `links: Array<InfraLink>`（0–45 项）
- `title?: string`
- `direction?: "LR" | "TB"`
- `tooltips?: Array<Tooltip>`

可搭配：[InfraZone]、[InfraLink]、[Tooltip]。

`Tooltip.target`：节点用 ID，分区用 `zone:分区名`，连接用 `起点ID>终点ID`，例如 `api>db`。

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
[InfraLink]: InfraLink.md
[Tooltip]: Tooltip.md
