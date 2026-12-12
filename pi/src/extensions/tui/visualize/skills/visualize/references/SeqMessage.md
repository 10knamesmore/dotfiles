# SeqMessage

从 `from` 指向 `to`，两者均为参与者 ID；相同表示自调用。`style` 区分同步、异步和返回。给消息绑定 FileLink 或 Tooltip 时，指定图内唯一的 `id`。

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

- `from: string`
- `to: string`
- `label: string`
- `style?: "sync" | "async" | "return"`
- `id?: string`
- `color?: string`

[SeqGroup]: SeqGroup.md
[SequenceDiagram]: SequenceDiagram.md
