# InfraZone

把一组节点放进带名称的分区，例如部署环境或网络区域。

放入：[InfraMap] 的 `zones`。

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

- `name: string`
- `nodes: Array<InfraNode>`（1–12 项）
- `tone?: "neutral" | "info" | "good" | "warn" | "bad"`

可搭配：[InfraNode]。

[InfraMap]: InfraMap.md
[InfraNode]: InfraNode.md
