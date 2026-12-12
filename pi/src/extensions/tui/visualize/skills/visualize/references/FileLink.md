# FileLink

`path` 填绝对路径或相对于会话工作目录的路径，`line` 从 1 开始，省略时只打开文件。

在 `Text` 或 `Row` 中，把可点击的文字写在标签内。在 `Dag.links` 或 `SequenceDiagram.links` 中用 `target` 指定节点、参与者或消息的 ID。每个目标只绑定一个位置。可搭配悬停 `hint`；带 `detail`、`code` 或 `link` 的 Tooltip 优先打开详情。

放入：[Row] 的 `children`、[Text] 的 `children`、[Dag] 的 `links`、[SequenceDiagram] 的 `links`。

## 渲染效果（60 列）

以 dotfiles 仓库为工作目录。点函数名或时序图的参与者看定义；点「创建资源」或「更新资源」的箭头，跳到各自的调用位置。

```text
由 execute_item 按操作类型选择分支。

操作类型：PlanAction

   ╭────────────────╮   ╭───────────────────╮
   │ ◇ execute_item │   │ ◇ execute_desired │
   ╰────────┬───────╯   ╰─────────┬─────────╯
┌ alt Create────────────────────────────────────┐
│           ┆     1. 创建资源     ┆             │
│           ├────────────────────▶┃             │
├╌ Update ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┤
│           ┆     2. 更新资源     ┃             │
│           ├────────────────────▶┃             │
└───────────────────────────────────────────────┘
            ┆                     ┆

╭────────────╮     ╭──────────────╮
│ PlanAction ├────▶│ execute_item │
╰────────────╯     ╰──────────────╯
```

## JSX 示例

```visualize
function App({ width }) {
  const file = "cli/dots/crates/dots/src/exec.rs";
  return (
    <Stack>
      <Text>由 <FileLink path={file} line={195}>execute_item</FileLink> 按操作类型选择分支。</Text>
      <Row>操作类型：<FileLink path="cli/dots/crates/dots-core/src/plan.rs" line={52}>PlanAction</FileLink></Row>
      <SequenceDiagram
        participants={[
          <SeqParticipant id="item" label="execute_item" />,
          <SeqParticipant id="desired" label="execute_desired" />,
        ]}
        steps={[
          <SeqGroup kind="alt" label="Create" steps={[
            <SeqMessage id="create" from="item" to="desired" label="创建资源" />,
          ]} elseLabel="Update" elseSteps={[
            <SeqMessage id="update" from="item" to="desired" label="更新资源" />,
          ]} />,
        ]}
        links={[
          <FileLink target="item" path={file} line={195} />,
          <FileLink target="desired" path={file} line={258} />,
          <FileLink target="create" path={file} line={215} />,
          <FileLink target="update" path={file} line={219} />,
        ]}
      />
      <Dag
        nodes={[<DagNode id="plan" label="PlanAction" />, <DagNode id="exec" label="execute_item" />]}
        edges={[["plan", "exec"]]}
        links={[
          <FileLink target="plan" path="cli/dots/crates/dots-core/src/plan.rs" line={52} />,
          <FileLink target="exec" path={file} line={195} />,
        ]}
      />
    </Stack>
  );
}
```

## 参数

- `path: string`
- `line?: number`
- `target?: string`
- `children?: text`（最多 8000 字符）

[Row]: Row.md
[Text]: Text.md
[Dag]: Dag.md
[SequenceDiagram]: SequenceDiagram.md
