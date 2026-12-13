# Viewport

浏览一个组件或 Scene。默认占终端行数的一半，随窗口调整；静态预览默认 24 行。用 `height` 固定高度（4–200 行，含一行工具栏）。`initialZoom` 为初始倍率（0.05–8），`initialFrame` 指定初始区域 ID。`follow` 指向要跟随的区域；手动移动后可在工具栏恢复跟随。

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

- `height?: number`
- `children: Array<component>`（1 项）
- `initialZoom?: number`
- `initialFrame?: string`
- `follow?: string`

## 浏览与缩放

只浏览一张图时可直接写 `<Viewport><Dag {...graph} /></Viewport>`。普通组件按空间重新布局，字号固定。场景中的分区见 [Scene]，放大后切换内容见 [Level]。

点击区域标题或 `Next` 定位，`Back` 回到选中区域。点击 `Focus` 后，方向键平移，`+` 和 `-` 缩放，`F` 适配，`Esc` 退出。fullscreen 还可拖动空白处平移；滚轮默认滚动对话，在聚焦的视口内才围绕指针缩放。

手动浏览会暂停 `follow`，点击 `Resume` 恢复。用父组件的 React 状态保存跨层级的选择。各层级只显示当前匹配的内容，隐藏层级中的 Frame 暂时无法跟随。

单个子组件最多按 1,024 列排版。固定字号下，`Fit` 后仍放不下的图可平移查看。位图只露出一部分时显示文字标签。

可搭配：[Scene]。

[Scene]: Scene.md
[Level]: Level.md
