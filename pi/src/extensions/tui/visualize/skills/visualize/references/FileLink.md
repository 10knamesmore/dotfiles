# FileLink

在 `Dag.links` 中用 `target` 指定节点 ID。`path` 填绝对路径或相对于会话工作目录的路径，`line` 从 1 开始，省略时只打开文件。每个节点最多一个源码位置。可搭配悬停 `hint`；带有 `detail`、`code` 或 `link` 的 Tooltip 会接管点击。

放入：[Dag] 的 `links`。

## 渲染效果（60 列）

以 dotfiles 仓库为工作目录时，点击节点可打开对应的定义。

```text
╭────────────╮     ╭──────────────╮
│ PlanAction ├────▶│ execute_item │
╰────────────╯     ╰──────────────╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Dag
      nodes={[
        <DagNode id="plan" label="PlanAction" />,
        <DagNode id="exec" label="execute_item" />,
      ]}
      edges={[["plan", "exec"]]}
      links={[
        <FileLink target="plan" path="cli/dots/crates/dots-core/src/plan.rs" line={52} />,
        <FileLink target="exec" path="cli/dots/crates/dots/src/exec.rs" line={195} />,
      ]}
    />
  );
}
```

## 参数

- `target: string`
- `path: string`
- `line?: number`

[Dag]: Dag.md
