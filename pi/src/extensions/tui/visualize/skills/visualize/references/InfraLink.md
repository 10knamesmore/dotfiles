# InfraLink

用 `from`、`to` 指定起点和终点的节点 ID。`label` 可标协议或数据，`style="dashed"` 将箭头画成虚线。

放入：[InfraMap] 的 `links`。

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

- `from: string`
- `to: string`
- `label?: string`
- `style?: "solid" | "dashed"`
- `color?: string`

[InfraMap]: InfraMap.md
