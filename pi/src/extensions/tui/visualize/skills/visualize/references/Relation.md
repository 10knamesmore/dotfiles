# Relation

`from` 和 `to` 填实体名称。默认 `1:N`，即一个 `from` 实体对应多个 `to` 实体。

放入：[Erd] 的 `relations`。

- `from: string`
- `to: string`
- `kind?: "1:1" | "1:N" | "N:1" | "N:M"`
- `label?: string`
- `color?: string`

```visualize
function App({ width }) {
  return (
    <Erd
      entities={[
        <Entity name="projects" fields={["id uuid PK"]} />,
        <Entity name="tasks" fields={["id uuid PK", "project_id uuid FK"]} />,
      ]}
      relations={[<Relation from="projects" to="tasks" kind="1:N" label="包含" />]}
    />
  );
}
```

[Erd]: Erd.md
