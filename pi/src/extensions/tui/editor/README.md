# Editor

管理 Pi 输入框、模型正文代码块和 `/copy` 选择器。

## 正文代码块

[正文渲染] 通过 `registerMarkdownTransformer` 处理 assistant 正文。普通代码块由独立的 Pi `Markdown` 组件完成语法高亮与折行，再把围栏换成圆角边框。顶层 `visualize` 围栏闭合后挂载 React 组件；顶层 `mermaid` 围栏逐行生成字符图。两者使用同一个[代码块外框]。

带颜色的边框行编码为 Markdown code span，保留代码中的空格、反引号与其他 Markdown 字符。列表和引用内的代码块使用所在容器的可用宽度。

普通代码框右上角的 `-[copy]-` 复制该块原文。React 和 Mermaid 标题栏的 `copy` 复制当前视图：渲染结果的纯文本或原始源码。`source` / `rendered` 切换视图；`hide` 折叠，`show` 回到折叠前的视图。fullscreen 下悬停时按钮加粗并加下划线，复制成功后显示绿色 `-[✓ ok]-`，1.5 秒后恢复。

自定义渲染器为每个围栏创建一个 `CodeBlockFrame`，通过 `source()` 提供原文、`renderBody(width)` 提供正文。`width` 已扣除外框留白。正文可提供 `copyText` 以保留原始排版；有交互的正文还可提供点击区域。流式更新时复用同一外框并调用 `invalidate()`，源码视图与折叠状态就能跨帧保留。

## 在 regular 模式下操作

[tlink] 将文件位置和按钮编码为终端链接。在 Rex 中用 ⌘+单击，在 Kitty 中用 Ctrl+单击。Pi 收到操作后，当前屏幕中的按钮会短暂高亮。输入框右上角显示最近一次操作：`▸` 表示已激活，`…` 表示等待，`✓` 表示完成，`✗` 提示出错。复制按钮和 `/copy` 都在 Pi 的剪贴板操作返回成功后显示 `✓ Copied`。远端通过 OSC 52 复制时，Pi 无法确认本机终端是否接受了写入。

复制滚动历史里的代码时，回到终端底部可查看结果。操作历史里的交互块时，底部会打开预览，反馈显示在 `[Esc close]` 所在行的右端。按 Esc 关闭；再次点击历史正文按钮可重新打开预览，继续操作预览里的按钮。滚动历史保留当时的画面。

同一会话的 Todo、代码块与交互组件共享一个[事件接收端]。切换 fullscreen 和 regular 会沿用它；退出会话或 `/reload` 后，旧的按钮链接失效。普通文件链接独立于接收端。Mermaid 外框需要在 Pi 设置中将 `markdown.mermaid` 设为 `"off"`，让扩展接收原始围栏。

## 复制

[复制选择器] 提供整条回复的 Markdown 原文、普通代码块原文以及交互块的渲染文本。

在 fullscreen 中，[复制高亮] 随选择器定位整条回复或选中的代码块。regular 中只在选择器标出当前项，保留终端滚动历史。

[回复正文组件]按渲染后的行列处理鼠标点击。它从 Pi 的 `AssistantMessageComponent` 读取 `lastMessage` 和 `isStreaming`，取得原始正文、流式状态和 `/copy` 定位所用的时间戳。

[正文渲染]: reply-markdown.ts
[代码块外框]: ../../../ui/code-block.ts
[回复正文组件]: reply-body.ts
[复制选择器]: copy.ts
[复制高亮]: copy-highlight.ts
[tlink]: ../../../../../cli/programs/tlink/README.md
[事件接收端]: ../../../ui/terminal-links.ts
