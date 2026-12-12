# SequenceDiagram

`participants` 从左到右列出参与者，`steps` 从上到下排列消息、注释和分组。消息默认编号，`numbered={false}` 可隐藏编号。用 `links` 把参与者绑定到定义，把消息绑定到调用处。

## 渲染效果（60 列）

顶部两列是参与者。实线箭头查订单，虚线箭头返回状态码；`alt` 框分出两种结果，「查询结果为空」是 API 列上的注释。

```text
   ╭──────────╮      ╭───────╮
   │ ◇ 客户端 │      │ ◇ API │
   ╰─────┬────╯      ╰───┬───╯
         ┆   1. 查订单   ┆
         ├──────────────▶┃
┌ alt 已找到──────────────────────────┐
│        ┆    2. 200     ┃            │
│        ┆◁┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤            │
├╌ 无记录 ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┤
│        ┆       ┌──────────────┐     │
│        ┆       │ 查询结果为空 │     │
│        ┆       └──────────────┘     │
│        ┆    3. 404     ┆            │
│        ┆◁┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤            │
└─────────────────────────────────────┘
         ┆               ┆
```

## JSX 示例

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

## 参数

- `participants: Array<SeqParticipant>`（1–10 项）
- `steps: Array<SeqMessage | SeqNote | SeqGroup>`（0–100 项）
- `title?: string`
- `numbered?: boolean`
- `links?: Array<FileLink>`
- `tooltips?: Array<Tooltip>`

可搭配：[SeqParticipant]、[SeqMessage]、[SeqNote]、[SeqGroup]、[FileLink]、[Tooltip]。

`Tooltip.target`：填写参与者或消息的 ID；需要绑定提示或源码的消息要显式指定 `id`。

[SeqParticipant]: SeqParticipant.md
[SeqMessage]: SeqMessage.md
[SeqNote]: SeqNote.md
[SeqGroup]: SeqGroup.md
[FileLink]: FileLink.md
[Tooltip]: Tooltip.md
