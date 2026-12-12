# Editor

管理 Pi 输入框、正文选区与批注、模型正文代码块和 `/copy` 选择器。

## 正文代码块

[正文渲染] 通过 `registerMarkdownTransformer` 处理 assistant 正文。[普通代码块]用 `Frame`、`Source` 和 `CopyButton` 同时排版正文、按钮和选区。顶层 `visualize` 围栏闭合后挂载 React 组件；顶层 `mermaid` 围栏逐行生成字符图。两者使用同一个[代码块外框]。

列表和引用按所在容器的可用宽度排版。[回复正文组件]读取 Markdown 排出的逐行前缀，把占位符替换为代码框。修改 TSX 后，在 `pi/` 下运行 `pnpm --filter @dotfiles/pi-editor build`，成功后执行 `/reload`。

普通代码框右上角的 `-[copy]-` 复制该块原文。React 和 Mermaid 标题栏的 `copy` 复制当前视图：渲染结果的纯文本或原始源码。`source` / `rendered` 切换视图；`hide` 折叠，`show` 回到折叠前的视图。fullscreen 下悬停时按钮加粗并加下划线，复制成功后显示绿色 `-[✓ ok]-`，1.5 秒后恢复。

自定义渲染器为每个围栏创建一个 `CodeBlockFrame`，通过 `source()` 提供原文、`renderBody(width)` 提供正文。`width` 已扣除外框留白。正文可提供 `copyText` 以保留原始排版；有交互的正文还可提供点击区域。流式更新时复用同一外框并调用 `invalidate()`，源码视图与折叠状态就能跨帧保留。

## 在 Rex 中打开网页

在 Rex 客户端的 **Settings > General > Client Info** 中开启 **Remote Control**。在 Pi fullscreen 模式下，单击 Markdown 中的 HTTP(S) 链接，`rex open` 会在当前客户端打开网页，并自动转发远端的 `localhost` 端口。打开失败时，Pi 会显示原因和原始 URL。

## 在 regular 模式下操作

[tlink] 将文件位置和按钮编码为终端链接。在 Rex 中用 ⌘+单击，在 Kitty 中用 Ctrl+单击。Pi 收到操作后，当前屏幕中的按钮会短暂高亮。输入框右上角显示最近一次操作：`▸` 表示已激活，`…` 表示等待，`✓` 表示完成，`✗` 提示出错。复制按钮和 `/copy` 都在 Pi 的剪贴板操作返回成功后显示 `✓ Copied`。远端通过 OSC 52 复制时，Pi 无法确认本机终端是否接受了写入。

复制滚动历史里的代码时，回到终端底部可查看结果。操作历史里的交互块时，底部会打开预览，反馈显示在 `[Esc close]` 所在行的右端。按 Esc 关闭；再次点击历史正文按钮可重新打开预览，继续操作预览里的按钮。滚动历史保留当时的画面。

同一会话的 Todo、代码块与交互组件共享一个[事件接收端]。切换 fullscreen 和 regular 会沿用它；退出会话或 `/reload` 后，旧的按钮链接失效。普通文件链接独立于接收端。Mermaid 外框需要在 Pi 设置中将 `markdown.mermaid` 设为 `"off"`，让扩展接收原始围栏。

## 复制

### 在 fullscreen 拖选

在对话区按住鼠标左键拖选，松开后点击选区旁的 `-[copy]-`，或按 `Ctrl+X` 复制。按 `Esc` 取消选区。扩展在当前 fullscreen 界面关闭自动复制，不改写 Pi 的设置文件。

按钮可见时，点击和 `Ctrl+X` 都在按钮上显示结果：写入中为 `-[wait]-`，成功显示绿色 `-[✓ ok]-`，失败显示红色 `-[fail]-`。1.5 秒后恢复 `-[copy]-`，保留选区。

松开鼠标后，选区和复制按钮随原文滚动。选区完全滚出屏幕或被 Todo 浮窗完全遮住时，按钮暂时隐藏，`Ctrl+X` 仍能复制整个选区，并使用 Pi 的全局提示。

可以从半行开始、跨消息拖到另一处，也可以在视口边缘继续滚动。拖选经过控件时不会触发它们。高亮、复制和引用共用[选区范围][源码选区]。

- Markdown 正文保留显示的文字和显式换行，自动折行合回原行。标题标记、列表符号和引用边线不进入选区。
- 表格只选单元格内容。复制时同一单元格的折行会合并，列用 Tab 分隔，行之间换行。
- 普通代码块和展开的 Read 输出保留缩进、空行和完整选中的 Tab，跳过代码框、复制按钮和 Read 行号。
- Bash 只取命令和输出，跳过提示符、计时和空输出提示。Todo 工具记录保留操作、阶段、任务和原因。折叠时只选当前可见的内容。

没有选区映射的内容按显示行取可见文本。窗口重排或内容更新使选中行的文字、来源或位置变化时，临时选区会清除，请重新选择。

### 引用和评论

在选区旁点 `Quote` 把快照加入草稿，或点 `Comment` 就地写评论。一次跨块拖选共用一个编号。评论框内 `Shift+Enter` 换行，`Enter` 保存，`Esc` 取消。保存后正文和光标位置不变。

在输入框上方的 `Annotations` 区域点击条目回到原文，`[edit]` 修改评论，`[×]` 删除，点击标题折叠。`Ctrl+S` 暂存或恢复整份草稿，`Ctrl+G` 在外部编辑器里展开全部批注。未发的批注和暂存列表只在当前进程中保留。

回到主输入框后按 `Enter` 一起发送。运行中 `Enter` 追加指示，`Alt+Enter` 排队追问。点击历史摘要或回复里的 `[#1]` 查看对应快照；能定位时可点 `[source]` 回到原文。

### 复制整条回复或整个代码块

[复制选择器] 提供整条回复的 Markdown 原文、普通代码块原文以及交互块的渲染文本。

在 fullscreen 中，[复制高亮] 随选择器定位整条回复或选中的代码块。regular 中只在选择器标出当前项，保留终端滚动历史。

[回复正文组件]按渲染后的行列处理鼠标点击。它从 Pi 的 `AssistantMessageComponent` 读取 `lastMessage` 和 `isStreaming`，取得原始正文、流式状态和 `/copy` 定位所用的时间戳。

[正文渲染]: reply-markdown.ts
[普通代码块]: ordinary-code.tsx
[代码块外框]: ../../../ui/code-block.ts
[回复正文组件]: reply-body.ts
[复制选择器]: copy.ts
[复制高亮]: copy-highlight.ts
[源码选区]: selection/index.ts#L94
[tlink]: ../../../../../cli/programs/tlink/README.md
[事件接收端]: ../../../ui/terminal-links.ts
