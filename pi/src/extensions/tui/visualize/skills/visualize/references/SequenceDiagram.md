# SequenceDiagram

`participants` 从左到右列出参与者，`steps` 从上到下排列消息、注释和分组。消息默认编号，`numbered={false}` 可隐藏编号。

- `participants: Array<SeqParticipant>`（1–10 项）
- `steps: Array<SeqMessage | SeqNote | SeqGroup>`（0–100 项）
- `title?: string`
- `numbered?: boolean`
- `tooltips?: Array<Tooltip>`

可搭配：[SeqParticipant]、[SeqMessage]、[SeqNote]、[SeqGroup]、[Tooltip]。

`Tooltip.target`：填写参与者或消息的 ID；需要附提示的消息要显式指定 `id`。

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

[SeqParticipant]: SeqParticipant.md
[SeqMessage]: SeqMessage.md
[SeqNote]: SeqNote.md
[SeqGroup]: SeqGroup.md
[Tooltip]: Tooltip.md
