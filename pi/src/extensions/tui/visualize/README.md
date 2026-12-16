# Visualize

在 Pi 回复的顶层 `visualize` 围栏里定义 `function App({ width, cwd })` 并返回 JSX。`width` 是可用列数，`cwd` 是会话工作目录。每个回复块在独立的 QuickJS 实例中运行 React，通过 `React.useState`、`Button onClick` 在本地更新。场景示例与组件索引见 [visualize skill]。

组件中用 `useFile(path)` 读取 UTF-8 字符串，保留空白和换行；用 `useJson(path)` 直接取得解析后的 JSON 值。两个 Hook 在首次挂载或路径变化时读取普通文件，调整宽度、排序和其他重绘复用同一快照。单文件上限为 4 MiB，读取或解析失败时在块内显示路径和错误。

要运行本地文件里的 `App`，在 `visualize` 围栏里单独写 `useFile("report.jsx")`。这种入口写法只接受字符串字面量，会在挂载时编译并执行文件，请使用可信的 JSX。也可以在新回复中直接 `import App from "./report.jsx"`，或导入已有组件，给它传入新的初始参数。

静态 `import` 和 `export … from` 支持 `./`、`../` 开头且写明 `.jsx`、`.js`、`.tsx` 或 `.ts` 扩展名的路径。内联入口从会话工作目录解析导入，文件从导入方目录解析。数据 Hook 始终相对会话工作目录。每个回复块最多 32 份源码，含入口共 100,000 个字符；按规范化路径去重，模块在同一实例内只初始化一次。循环依赖、动态 `import()` 和外部包解析不可用。

标题栏的 `source` / `rendered` 切换 JSX 与渲染结果。`copy` 复制当前视图；`/copy` 选择此块时复制渲染文本。`hide` 收起内容；收起时，`show` 恢复先前视图，`source` 直接打开源码。React 状态、排序、选项和批注随视图切换保留。

复制按钮与正文代码框共享[反馈样式]。fullscreen 下悬停时使用 accent 色、加粗和下划线；剪贴板写入成功后显示绿色 `-[✓ ok]-`，1.5 秒后恢复。regular 下按钮短暂高亮，操作反馈显示在输入框右上角或历史预览底栏。`… Queued` 表示消息正在排队，`✓ Sent` 表示 Pi 已接收消息；Gallery 的 `✓ Echoed locally` 表示仅在本地回显。

Table 支持列头升序／降序排序、点击单元格查看并复制完整原文，以及按当前显示顺序复制含列头的 CSV。CSV 保留单元格空白和换行，使用逗号分隔、双引号转义及 CRLF 行分隔。排序不改变 tooltip 与批注使用的原始行编号。代码和单元格原文在查看时折行，复制不包含视觉折行。

## CSV 和 TSV

在 Pi 回复中用顶层 `csv` 或 `tsv` 代码块直接展示数据。围栏闭合后，第一条记录作为列名，点击列名切换升序和降序。TSV 用实际的 Tab 分列。字段可以用双引号包住，字段内的双引号写成 `""`。空行跳过，前导零保留。

点 `source` 查看原文。标题栏的 `copy` 和 `/copy` 都保留原始格式和行序。要导出排序后的数据，点表格上方的 `copy CSV`，两种输入都导出为 CSV。

表格最多显示 16 列、100 条数据，每个数据单元格最多 300 个字符。超出限制、列数不齐或引号未闭合时，Pi 显示普通代码块和错误提示。

## 使用

通过仓库的 `dots sync` 分发。[入口] 向 [editor] 注册回复块，向 Pi 注册 [visualize skill]。

`dots sync` 同时将 `visualize-preview` 链接到 `~/.local/bin/`。运行 `visualize-preview --example Stack --width 40` 查看组件的初始布局，或用 `visualize-preview report.jsx` 预览自己的 JSX；省略文件时从 stdin 读取。命令与组件参考页共用文本渲染逻辑。

组件渲染、数据校验或按钮回调失败时，出错处显示 `[! 错误摘要]`，同级组件仍可操作。JSX 无法编译或运行时中断时，占位符覆盖整个回复块。点击占位符会把错误插入当前对话的编辑框，可编辑后手动发送；`source` 可查看 JSX 原文。

| 命令                          | 用途                                                             |
| ----------------------------- | ---------------------------------------------------------------- |
| `/visualize-gallery`          | 展示全部组件示例                                                 |
| `/visualize-gallery canvas`   | 试用二进制编辑器和点阵画布，查看 [Canvas] 的点击、悬停和拖动写法 |
| `/visualize-gallery input`    | 编辑正则表达式，粘贴多行日志，复制匹配结果                       |
| `/visualize-gallery viewport` | 点区域标题放大，浏览 DAG 和时序图                                |
| `/visualize-gallery live`     | 输入日志文件路径，查看、暂停和恢复尾部更新                       |
| `/visualize-gallery nvim`     | 打开 `visualize-preview` 的源码，查看光标和选区对应的调用        |

在 Pi 的 fullscreen 模式中直接使用鼠标。regular 模式通过[终端链接]激活按钮、选项、排序和折叠等操作，Rex 用 ⌘+单击，Kitty 用 Ctrl+单击。悬停、拖动和滚轮缩放需要 fullscreen。

正文 widget 的按钮发送后续用户消息；Gallery 中的按钮只在本地回显。宽表格和图表可点击底部的 `‹` / `›` 横向移动。图片需要支持 Kitty graphics protocol 的终端。

**打开源码。** 主对话和侧边对话都可用 [FileLink] 通过 tlink 打开文件，路径相对于会话工作目录，`line` 从 1 开始。省略行号时只打开文件。

- 文字：在 `Text` 或 `Row` 内用 `FileLink` 包住要点击的文字。长句用 `Text`，折行后每段仍指向同一位置。`Row` 保持单行，超出宽度的内容会被裁掉。
- 图：在 `Dag.links` 或 `SequenceDiagram.links` 中填写 `target`。节点或参与者可指向定义，带 ID 的消息可指向调用处。消息文字和箭头都可点击。只露出一部分时，先点一次让目标移入视窗；比视窗还宽的箭头可直接点击可见部分。
- 同一目标有 Tooltip 时，`hint` 保留跳转，`detail`、`code` 或 `link` 优先打开详情。批注模式中点击仍用于选取批注对象。

点击 `[ notes ]` 进入批注模式，再点击要批注的元素；Shift+点击可选中上一级元素。再次点击 `[ notes ]` 离开批注模式。点击批注行可编辑，保存空文本可删除该条批注。主会话的批注先汇入消息框供用户审阅和发送；侧边对话的批注可直接发送为后续消息。

Pi 会话保存围栏原文。使用外部入口时，`source` 显示引用文件的那一行。恢复会话会重读外部 JSX 和数据文件，交互状态重置，批注不持久化。

## 输入、复制与缩放

点击 [TextInput] 或 [TextArea]，终端底部会出现带标签的编辑框。每次修改都调用 `onChange`，正文同步显示结果。`Enter` 完成，`Shift+Enter` 在多行框换行，`Esc` 把值恢复到本次编辑前。`Tab` / `Shift+Tab` 切换当前块中可见的输入框，到边界时退出编辑。Pi 草稿保留，输入内容不会自动发到对话。

用 `<Button copy={JSON.stringify(state)}>复制 JSON</Button>` 复制当前结果。`copy` 最多 30,000 个字符，保留空白和换行，空字符串也执行复制。`copyUrl` 仍可复制链接。要向对话发送摘要，另用 `send`（最多 500 个字符）。[Button] 的这三项和 `onClick` 互斥；都省略时点击会发送按钮文字。

[Viewport] 默认占终端行数的一半，随窗口调整；静态预览默认 24 行。用 `height` 固定高度，取 4–200 行，含一行工具栏。用 [Scene] 在同一坐标系里放多个 [Frame]。点区域标题或 `Next` 定位，`Back` 返回已选区域。用 [Level] 指定每个区域放大后才展示的内容。字号保持不变；`Fit` 后单图仍放不下时，可以继续平移。

在正文里，滚轮照常滚动对话。点击 `Focus` 后用方向键平移、`+` / `-` 缩放、`F` 适配、`Esc` 退出。fullscreen 中还可拖空白处平移，在聚焦的视口内滚动时围绕指针缩放。滑块和声明了拖动事件的 Canvas 区域保留自己的手势。

## 实时来源

| Hook                                     | 返回值与更新方式                                                                                                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useLiveFile(path)`、`useLiveJson(path)` | `{ value, error }`。首次读取失败时 `value` 为 `undefined`；后续失败保留最近成功值。更新成功后 `error` 恢复为 `null`。文件上限 4 MiB。                                                              |
| `useLog(path, { lines, follow })`        | `{ value, error, truncated }`。`value` 是最近若干行的字符串数组，含未换行的末行。默认 200 行，可选 1–2,000 行，最多读末尾 256 KiB。`follow` 默认开启，关闭时停在当前内容，重新开启时读取最新尾部。 |
| `useNvimLocation()`                      | 已配对 Neovim 的文件路径、行号、修改状态和选区；未配对或断开时为 `null`。反向跳转用 [FileLink]。                                                                                                   |

每个回复块最多同时订阅 16 个来源。相同 Hook、路径与行数共享快照。[文件订阅] 每 200 ms 检查一次，应用在 40 ms 内合并通知。日志按最新文件尾部读取，快速追加或轮转可能跳过部分记录。卸载时释放订阅。`visualize-preview` 只读取初始数据，编辑器位置为 `null`。

`useNvimLocation()` 的 `line` 和 `selection.anchor` 从 1 开始，保留选择方向；字符选区记录字符列，块选区记录虚拟列。按磁盘源码映射时，`modified` 为真就只标记文件。视图默认只高亮；需要联动时把目标 ID 传给 `Viewport.follow`。目标完全移出画面才平移，手动操作后点 `Resume` 恢复跟随。

## 维护

终端图表布局和批注代码来自 [pi-openui] 0.2.0，导入基准为 [67aa779]，上游使用 [MIT 许可证]。

在[组件 spec] 修改 props、子组件或说明。运行时从 spec 创建 React 组件，并校验提交给布局的树。每个组件有一页参考，构建时运行[用法示例]，将终端渲染结果与 JSX 写入同一页。父子组件可以共用示例；颜色和交互对读图有影响时，可用 `caption` 说明。新增组件时，在 [visualize skill] 的场景表中加入链接。在 `pi/` 下生成 [JSX 类型]和[组件参考页]：

```bash
pnpm run build
pnpm run typecheck
```

[类型配置] 继承 workspace 的严格检查，仅关闭 `noUncheckedIndexedAccess`，以匹配导入代码的数组索引写法。

[visualize skill]: skills/visualize/SKILL.md
[FileLink]: skills/visualize/references/FileLink.md
[Canvas]: skills/visualize/references/Canvas.md
[Button]: skills/visualize/references/Button.md
[TextInput]: skills/visualize/references/TextInput.md
[TextArea]: skills/visualize/references/TextArea.md
[Viewport]: skills/visualize/references/Viewport.md
[Scene]: skills/visualize/references/Scene.md
[Frame]: skills/visualize/references/Frame.md
[Level]: skills/visualize/references/Level.md
[文件订阅]: src/react/sources.ts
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
[MIT 许可证]: https://github.com/newtonapple/pi-openui/blob/67aa779b0574a9e4c35684e69effa1394c317070/LICENSE
[pi-openui]: https://github.com/newtonapple/pi-openui
[67aa779]: https://github.com/newtonapple/pi-openui/tree/67aa779b0574a9e4c35684e69effa1394c317070
