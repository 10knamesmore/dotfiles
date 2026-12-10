# Relation

`from` 和 `to` 填实体名称。默认 `1:N`，即一个 `from` 实体对应多个 `to` 实体。

放入：[Erd] 的 `relations`。

## 渲染效果（60 列）

两个字段框各对应一个 `Entity`。「包含」连线右端的分叉表示一个项目可以有多个任务。

```text
╭──────────────╮        ╭──────────────────────╮
│ projects     │├─包含─<│ tasks                │
├──────────────┤        ├──────────────────────┤
│ id  uuid  PK │        │ id          uuid  PK │
╰──────────────╯        │ project_id  uuid  FK │
                        ╰──────────────────────╯
```

## JSX 示例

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

## 参数

- `from: string`
- `to: string`
- `kind?: "1:1" | "1:N" | "N:1" | "N:M"`
- `label?: string`
- `color?: string`

[Erd]: Erd.md
