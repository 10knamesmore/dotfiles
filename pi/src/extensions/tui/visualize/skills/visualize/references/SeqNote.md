# SeqNote

将注释放在 `over` 指定的参与者上方；填入另一参与者的 ID 作为 `to` 可让注释横跨两列。

放入：[SeqGroup] 的 `steps`、[SeqGroup] 的 `elseSteps`、[SequenceDiagram] 的 `steps`。

- `over: string`
- `text: string`
- `to?: string`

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

[SeqGroup]: SeqGroup.md
[SequenceDiagram]: SequenceDiagram.md
