# Dag

画依赖、分支与汇合。边写成 `[起点 ID, 终点 ID]`，两端都要出现在 `nodes` 里。省略 `direction` 时自动布局，也可指定从左到右或从上到下。用 `links` 让读者点击节点打开源码。

## 渲染效果（60 列）

```text
                 ╭──────╮
╭──────╮       ╭▶│ 编译 │
│      ├───────╯ ╰──────╯
│ 源码 │
│      ├─────╮
╰──────╯     │ ╭──────────╮
             ╰▶│ 静态检查 │
               ╰──────────╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Dag
      nodes={[
        <DagNode id="source" label="源码" />,
        <DagNode id="build" label="编译" />,
        <DagNode id="lint" label="静态检查" />,
      ]}
      edges={[["source", "build"], ["source", "lint"]]}
    />
  );
}
```

## 参数

- `nodes: Array<DagNode>`（1–60 项）
- `edges: Array<Array<string>>`（0–150 项）
- `edgeColors?: Array<string>`（0–150 项）
- `links?: Array<FileLink>`（0–60 项）
- `direction?: "LR" | "TB"`
- `title?: string`
- `tooltips?: Array<Tooltip>`

可搭配：[DagNode]、[FileLink]、[Tooltip]。

`Tooltip.target`：填写节点 ID，例如 `build`。

[DagNode]: DagNode.md
[FileLink]: FileLink.md
[Tooltip]: Tooltip.md
