# SeqParticipant

表示时序图的一列。`id` 在图内唯一，供消息和注释引用；`label` 是读者看到的名称。

放入：[SequenceDiagram] 的 `participants`。

- `id: string`
- `label: string`
- `kind?: "actor" | "service" | "database" | "queue" | "external"`
- `color?: string`

```visualize
function App({ width }) {
  return (
    <SequenceDiagram
      participants={[<SeqParticipant id="client" label="客户端" />, <SeqParticipant id="api" label="API" />]}
      steps={[
        <SeqMessage from="client" to="api" label="查订单" />,
        <SeqGroup kind="alt" label="已找到" steps={[
          <SeqMessage from="api" to="client" label="200" style="return" />,
        ]} elseLabel="无记录" elseSteps={[
          <SeqNote over="api" text="查询结果为空" />,
          <SeqMessage from="api" to="client" label="404" style="return" />,
        ]} />,
      ]}
    />
  );
}
```

[SequenceDiagram]: SequenceDiagram.md
