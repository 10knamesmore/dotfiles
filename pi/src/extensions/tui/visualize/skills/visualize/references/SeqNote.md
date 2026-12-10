# SeqNote

将注释放在 `over` 指定的参与者上方；填入另一参与者的 ID 作为 `to` 可让注释横跨两列。

放入：[SeqGroup] 的 `steps`、[SeqGroup] 的 `elseSteps`、[SequenceDiagram] 的 `steps`。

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

- `over: string`
- `text: string`
- `to?: string`

[SeqGroup]: SeqGroup.md
[SequenceDiagram]: SequenceDiagram.md
