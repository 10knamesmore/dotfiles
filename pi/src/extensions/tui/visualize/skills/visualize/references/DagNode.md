# DagNode

`id` 在图内唯一，供边和 Tooltip 引用；`label` 是显示名称。需要看执行进度时可加 `status`。

放入：[Dag] 的 `nodes`。

- `id: string`
- `label: string`
- `status?: "done" | "running" | "failed" | "pending" | "skipped"`
- `color?: string`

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

[Dag]: Dag.md
