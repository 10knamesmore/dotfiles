# Erd

同时展示实体、字段和关系基数。每个实体名称唯一；关系两端引用该图里的实体。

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

- `entities: Array<Entity>`（1–20 项）
- `relations: Array<Relation>`（0–40 项）
- `title?: string`
- `tooltips?: Array<Tooltip>`

可搭配：[Entity]、[Relation]、[Tooltip]。

`Tooltip.target`：填写实体名或 `实体名.字段名`，例如 `tasks.project_id`。

[Entity]: Entity.md
[Relation]: Relation.md
[Tooltip]: Tooltip.md
