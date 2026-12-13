# Frame

x、y 是左上角在场景中的列、行坐标，w、h 是正整数宽高。同层区域不重叠，id 在一个视口内唯一。active 高亮区域。内容可以是普通组件或一组 Level。

放入：[Scene] 的 `children`。

## 渲染效果（60 列）

窄屏上下排列，宽屏并排。点「入口」或「应用」的标题放大该区，查看更多步骤。点 `Fit` 返回全景。

```text
             ╭ 入口 ─────────────────────────╮
             │╭──────╮                       │
             ││ 读取 │                       │
             │╰─┬────╯                       │
             │  │                            │
             │  ▼                            │
             │╭──────╮                       │
             ││ 预览 │                       │
             │╰──────╯                       │
             │                               │
             ╰───────────────────────────────╯

             ╭ 应用 ─────────────────────────╮
             │ ╭────────╮      ╭────────╮    │
             │ │ ◇ 预览 │      │ ◇ 应用 │    │
             │ ╰────┬───╯      ╰────┬───╯    │
             │      ┆   1. render   ┆        │
             │      ├──────────────▶┃        │
             │      ┆  2. dispose   ┃        │
             │      ├──────────────▶┃        │
             │      ┆               ┆        │
             │                               │
             ╰───────────────────────────────╯
Focus − + Fit ← ↑ ↓ → Next  55%
```

## JSX 示例

```visualize
function App({ width }) {
  const stacked = width < 96;
  const h = stacked ? 20 : 26;
  return (
    <Viewport>
      <Scene>
        <Frame id="cli" title="入口" x={0} y={0} w={60} h={h}>
          <Level><Text>读取 JSX</Text></Level>
          <Level minWidth={16} minHeight={10}>
            <Dag direction="TB" nodes={[<DagNode id="a" label="读取" />, <DagNode id="b" label="预览" />]}
              edges={[["a", "b"]]} />
          </Level>
          <Level minWidth={42} minHeight={20}>
            <Dag direction="TB"
              nodes={["文件", "标准输入", "内置示例", "生成预览", "输出文本", "输出诊断"]
                .map(id => <DagNode key={id} id={id} label={id} />)}
              edges={[["文件", "生成预览"], ["标准输入", "生成预览"], ["内置示例", "生成预览"],
                ["生成预览", "输出文本"], ["生成预览", "输出诊断"]]} />
          </Level>
        </Frame>
        <Frame id="app" title="应用" x={stacked ? 0 : 64} y={stacked ? h + 2 : 0} w={60} h={h}>
          <Level><Text>运行预览</Text></Level>
          <Level minWidth={31} minHeight={10}>
            <SequenceDiagram
              participants={[<SeqParticipant id="p" label="预览" />, <SeqParticipant id="a" label="应用" />]}
              steps={[
                <SeqMessage from="p" to="a" label="render" />,
                <SeqMessage from="p" to="a" label="dispose" />,
              ]} />
          </Level>
          <Level minWidth={44} minHeight={20}>
            <SequenceDiagram
              participants={[<SeqParticipant id="p" label="预览" />, <SeqParticipant id="a" label="应用" />]}
              steps={[
                <SeqMessage from="p" to="a" label="mount" />,
                <SeqMessage from="p" to="a" label="render" />,
                <SeqMessage from="a" to="p" label="组件树" style="return" />,
                <SeqMessage from="p" to="p" label="renderTree" />,
                <SeqMessage from="p" to="p" label="rowsToLines" />,
                <SeqMessage from="p" to="a" label="dispose" />,
              ]} />
          </Level>
        </Frame>
      </Scene>
    </Viewport>
  );
}
```

## 参数

- `id: string`
- `x: number`
- `y: number`
- `w: number`
- `h: number`
- `title?: string`
- `active?: boolean`
- `children: Array<component>`（0–40 项）

可搭配：[Scene]、[Level]。

[Scene]: Scene.md
[Level]: Level.md
