# Visualize

在 Pi 回复的顶层 `visualize` 围栏里定义 `function App({ width, cwd })` 并返回 JSX。`width` 是可用列数，`cwd` 是会话工作目录。每个回复块在独立的 QuickJS 实例中运行 React，通过 `React.useState`、`Button onClick` 在本地更新。场景示例与组件索引见 [visualize skill]。

组件中用 `useFile(path)` 读取 UTF-8 字符串，保留空白和换行；用 `useJson(path)` 直接取得解析后的 JSON 值。两个 Hook 在首次挂载或路径变化时读取普通文件，调整宽度、排序和其他重绘复用同一快照。单文件上限为 4 MiB，读取或解析失败时在块内显示路径和错误。

要运行本地文件里的 `App`，在 `visualize` 围栏里单独写 `useFile("report.jsx")`。这种入口写法只接受字符串字面量，会在挂载时编译并执行文件，请使用可信的 JSX。外部文件和内联 JSX 同样限 100,000 字符。入口和组件中的相对路径都从会话工作目录解析。

标题栏的 `source` / `rendered` 切换 JSX 与渲染结果。`copy` 复制当前视图；`/copy` 选择此块时复制渲染文本。`hide` 收起内容；收起时，`show` 恢复先前视图，`source` 直接打开源码。React 状态、排序、选项和批注随视图切换保留。

复制按钮与正文代码框共享[反馈样式]。fullscreen 下悬停时使用 accent 色、加粗和下划线；剪贴板写入成功后显示绿色 `-[✓ ok]-`，1.5 秒后恢复。regular 下按钮短暂高亮，操作反馈显示在输入框右上角或历史预览底栏。`… Queued` 表示消息正在排队，`✓ Sent` 表示 Pi 已接收消息；Gallery 的 `✓ Echoed locally` 表示仅在本地回显。

Table 支持列头升序／降序排序、点击单元格查看并复制完整原文，以及按当前显示顺序复制含列头的 CSV。CSV 保留单元格空白和换行，使用逗号分隔、双引号转义及 CRLF 行分隔。排序不改变 tooltip 与批注使用的原始行编号。代码和单元格原文在查看时折行，复制不包含视觉折行。

## 使用

通过仓库的 `dots sync` 分发。[入口] 向 [editor] 注册回复块，向 Pi 注册 [visualize skill]。

`dots sync` 同时将 `visualize-preview` 链接到 `~/.local/bin/`。运行 `visualize-preview --example Stack --width 40` 查看组件的初始布局，或用 `visualize-preview report.jsx` 预览自己的 JSX；省略文件时从 stdin 读取。命令与组件参考页共用文本渲染逻辑。

组件渲染、数据校验或按钮回调失败时，出错处显示 `[! 错误摘要]`，同级组件仍可操作。JSX 无法编译或运行时中断时，占位符覆盖整个回复块。点击占位符会把错误插入当前对话的编辑框，可编辑后手动发送；`source` 可查看 JSX 原文。

| 命令                        | 用途                                                             |
| --------------------------- | ---------------------------------------------------------------- |
| `/visualize-gallery`        | 展示全部组件示例                                                 |
| `/visualize-gallery canvas` | 试用二进制编辑器和点阵画布，查看 [Canvas] 的点击、悬停和拖动写法 |
| `/visualize-gallery dag`    | 按前缀选择示例，如 `dag`、`table`、`tabs`、`choice`、`image`     |

在 Pi 的 fullscreen 模式中直接使用鼠标。regular 模式通过[终端链接]激活按钮、选项、排序和折叠等操作，Rex 用 ⌘+单击，Kitty 用 Ctrl+单击。悬停、拖动和滚轮缩放需要 fullscreen。

正文 widget 的按钮发送后续用户消息；Gallery 中的按钮只在本地回显。宽表格和图表可点击底部的 `‹` / `›` 横向移动。图片需要支持 Kitty graphics protocol 的终端。

**打开源码。** 主对话和侧边对话都可用 [FileLink] 通过 tlink 打开文件，路径相对于会话工作目录，`line` 从 1 开始。省略行号时只打开文件。

- 文字：在 `Text` 或 `Row` 内用 `FileLink` 包住要点击的文字。长句用 `Text`，折行后每段仍指向同一位置。`Row` 保持单行，超出宽度的内容会被裁掉。
- 图：在 `Dag.links` 或 `SequenceDiagram.links` 中填写 `target`。节点或参与者可指向定义，带 ID 的消息可指向调用处。消息文字和箭头都可点击。只露出一部分时，先点一次让目标移入视窗；比视窗还宽的箭头可直接点击可见部分。
- 同一目标有 Tooltip 时，`hint` 保留跳转，`detail`、`code` 或 `link` 优先打开详情。批注模式中点击仍用于选取批注对象。

点击 `[ notes ]` 进入批注模式，再点击要批注的元素；Shift+点击可选中上一级元素。再次点击 `[ notes ]` 离开批注模式。点击批注行可编辑，保存空文本可删除该条批注。主会话的批注先汇入消息框供用户审阅和发送；侧边对话的批注可直接发送为后续消息。

Pi 会话保存围栏原文。使用外部入口时，`source` 显示引用文件的那一行。恢复会话会重读外部 JSX 和数据文件，交互状态重置，批注不持久化。

## 维护

终端图表布局和批注代码来自 [pi-openui] 0.2.0，导入基准为 [67aa779]，保留 [MIT 许可证]。

在[组件 spec] 修改 props、子组件或说明。运行时从 spec 创建 React 组件，并校验提交给布局的树。每个组件有一页参考，构建时运行[用法示例]，将终端渲染结果与 JSX 写入同一页。父子组件可以共用示例；颜色和交互对读图有影响时，可用 `caption` 说明。新增组件时，在 [visualize skill] 的场景表中加入链接。在 `pi/` 下生成 [JSX 类型]和[组件参考页]：

```bash
pnpm run build
pnpm run typecheck
```

[类型配置] 继承 workspace 的严格检查，仅关闭 `noUncheckedIndexedAccess`，以匹配导入代码的数组索引写法。

[visualize skill]: skills/visualize/SKILL.md
[FileLink]: skills/visualize/references/FileLink.md
[Canvas]: skills/visualize/references/Canvas.md
[组件参考页]: skills/visualize/references/
[用法示例]: component-examples.ts
[组件 spec]: src/lang/library.ts
[JSX 类型]: reply.d.ts
[editor]: ../editor/README.md
[终端链接]: ../editor/README.md#L15
[入口]: index.ts
[类型配置]: tsconfig.json
[反馈样式]: ../../../ui/action-feedback.ts
[代码块边框]: ../../../ui/code-block.ts
[MIT 许可证]: LICENSE
[pi-openui]: https://github.com/newtonapple/pi-openui
[67aa779]: https://github.com/newtonapple/pi-openui/tree/67aa779b0574a9e4c35684e69effa1394c317070
