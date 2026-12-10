# InfraMap

按分区画节点和连接，整张图最多 30 个节点。`LR` 横向排列分区（默认），`TB` 纵向排列。

## 渲染效果（60 列）

外框对应部署分区，内框对应服务或数据库；标有 SQL 的箭头从 API 跨区指向 Postgres。

```text
┌─ 应用区 ────┐     ┌─ 数据区 ─────────┐
│             │     │                  │
│  ╭───────╮  │     │  ╭────────────╮  │
│  │ ◇ API │●─┼─SQL─┼─▶│ ◎ Postgres │  │
│  ╰───────╯  │     │  ╰────────────╯  │
│             │     │                  │
└─────────────┘     └──────────────────┘
```

## JSX 示例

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

## 参数

- `zones: Array<InfraZone>`（1–8 项）
- `links: Array<InfraLink>`（0–45 项）
- `title?: string`
- `direction?: "LR" | "TB"`
- `tooltips?: Array<Tooltip>`

可搭配：[InfraZone]、[InfraLink]、[Tooltip]。

`Tooltip.target`：节点用 ID，分区用 `zone:分区名`，连接用 `起点ID>终点ID`，例如 `api>db`。

[InfraZone]: InfraZone.md
[InfraLink]: InfraLink.md
[Tooltip]: Tooltip.md
