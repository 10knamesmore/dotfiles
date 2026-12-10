# Entity

用 `name` 标识实体，`fields` 每项写作“字段名 类型 标记”，例如 `id uuid PK`、`user_id uuid FK`、`email text UNIQUE`。

放入：[Erd] 的 `entities`。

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

- `name: string`
- `fields: Array<string>`（0–30 项）
- `color?: string`

[Erd]: Erd.md
