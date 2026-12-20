---
name: terminal-use
description: 用 python_repl 的 terminal_use 操作 Pi headless 终端或真实 Kitty 窗口：启动、列出和重新 attach、读取屏幕与 cells、发送键盘鼠标输入、等待退出；真实桌面、人工接管、截图和 shell 命令追踪使用 terminal.kitty。
---

# Terminal Use

通过 `python_repl` 使用 `import terminal_use as terminal`。默认入口启动 Pi 会话拥有的 headless PTY + libghostty，不需要 Kitty、kitten 或显示器。真实桌面窗口使用 `terminal.kitty`。

## 默认 headless 终端

```python
import terminal_use as terminal

session = terminal.launch(["sh", "-c", "printf 'name: '; read name; echo \"Hello, $name\""])
```

- `terminal.launch(argv=None, *, cwd=None, env=None, cols=120, rows=40)` 启动终端并返回 `Session`；省略 `argv` 时运行默认 shell。`env` 覆盖 Python worker 环境中的变量。终端使用 `TERM=xterm-256color`，不继承 Kitty 连接信息。
- `terminal.list()` 返回当前 Pi 会话中的终端摘要列表，每项含 `id`；`terminal.attach(id)` 重新取得 `Session`。终端由 Pi 进程持有，Python worker 重启或切换会话树分支后，用 `list()` 和 `attach()` 找回原终端。
- 用户可以用 `/terminal` 从列表中选择终端，按 `l` 或 `Enter` 查看、`i` 接管。交接时说明 PID，暂停输入；继续操作前重新读屏，行列数可能已变。
- `session.detach()` 只停用当前 Python 句柄，终端继续运行。同一 Pi 会话退出时清理全部 headless 终端。

## 交互

```python
session.read(wait_for={"contains": "name:"}, timeout=5)
session.send_text("Ada")
session.send_key("enter")
screen = session.read(wait_for={"contains": "Hello, Ada"}, timeout=5, cells=True)
print(screen["wait"], screen["text"])
print(screen["cells"][0][0]["foreground"])
session.close()
```

- `read(wait_for=..., timeout=...)` 支持 `contains` 或 `regex`，匹配 `rect` 内的文字。没有 `wait_for` 时 `timeout` 必须为 0；等待超时返回最后一次快照，`status` 已结束也可能提前结束等待。
- 键名使用 US 基础键位；修饰键分开传，例如 `send_key("ctrl", "c")`。`"A"` 不隐含 Shift；字面文字用 `send_text()`，大写按键用 `send_key("shift", "a")`。导航键可带修饰键。
- `paste()` 根据程序当前模式使用 bracketed paste。`write(bytes)` 发送原始输入字节；读取输出使用 `read()` 或 `history()`。输入返回值只表示事件是否编码并提交到 PTY，后续应等待程序的独特提示或状态变化，不用任意固定 sleep 代替业务条件。
- 鼠标坐标使用实际终端网格的 0 基列/行：`session.click(col=12, row=4)`。拖动时每次 `mouse_move` 显式带 `button`；滚轮用 `scroll(direction="down", steps=3, col=12, row=4)`。程序没有启用相应鼠标报告时返回 `False`。
- headless 终端使用 `8×16` 虚拟像素 cell：PTY 像素尺寸按列数×8、行数×16 报告，鼠标坐标也按该网格换算。
- `read(rect=...)` 按终端 cell 裁剪文字与 cells；Python 字符索引不等于列坐标。
- `cells=True` 返回按索引/切片延迟解码的不可变共享内存行视图；后续输出不会修改已返回的快照。颜色、粗体等字段在每个 cell 字典中。
- 长输出用 `history()` 读取当前屏幕与 scrollback；不提供原始 PTY 输出。`resize(cols=..., rows=...)` 精确调整 PTY 与网格；`signal(name, target=...)` 向 `foreground`、`process` 或 `process_group` 发信号。

## 退出与清理

`inspect()["status"]` 或 `read()["status"]` 的 `kind` 为：

- `running`：初始子进程仍运行。
- `exited`：含 `code: int | null` 与 `signal: int | null`。
- `error`：含 `error: str`，表示 PTY 读取等运行错误。

`wait()` 等待状态离开 `running`；超时不会杀死进程。自然退出后仍可 `read()` 和 `history()` 重读最终屏幕，直到显式 `close()` 释放。`close()` 会停止仍在运行的进程，等待退出并释放终端；超时则不释放，可稍后重试。`session.closed` 表示状态已结束；显式关闭后，读取、输入、尺寸和信号等操作会报错，`inspect()` 与 `wait()` 使用最后记录。

不要关闭不归当前任务所有的终端来清理 Python 状态。headless 没有 `focus()`、`screenshot()`、`wait_command()`、`command_output()` 和 `fit_grid()`；等待 shell 命令结束时等待程序自己的输出标记。

## 真实 Kitty 窗口

需要 PATH 中的 `kitty` 和 `kitten`。用于人工接管、截图和 shell integration 命令追踪：

```python
session = terminal.kitty.launch(["nvim", "."])
session.focus()  # 展示给用户接管
display_image(session.screenshot())
```

- `terminal.kitty.launch()` 创建新的 Kitty 实例和初始桌面窗口；`hidden=True` 隐藏初始窗口，`focus()` 不取消隐藏。省略 `argv` 运行默认 shell。通过 `session.instance` 访问实例，只有需要额外桌面窗口时才调用 `open_window()`；`open_tab()`/`open_split()` 使用实例当前活动位置。
- 接管已有窗口时，先通过 `terminal.kitty.list_instances()` 确认目标，再用 `kitty = terminal.kitty.connect(socket=...)`、`kitty.list_windows()` 和 `kitty.attach(window_id=...)`。`connect()` 不带参数时读取 `KITTY_LISTEN_ON`。窗口 ID 只在一个实例内有效。
- `session.screenshot()` 返回目标分屏 PNG bytes，要求目标在活动 tab 且未被布局隐藏；SDK 不自动切换焦点或布局。截图必须在窗口关闭前获取；关闭记录只保留文字与 cells，不导出源图片或 placement。
- `cols/rows` 在 Kitty 中是近似请求。`fit_grid()` 或 `resize(allow_font_resize=True)` 会调整同一桌面窗口共享字号，影响窗口内所有终端，只有明确接受该影响时才使用。实际尺寸看 `read()["full_size"]` 或 `inspect()`；headless 的 `resize()` 不需要这些选项。
- `wait_command(after=...)` 与 `command_output()` 依赖 shell integration。Kitty 的 `wait()` 等待窗口关闭；没报告退出码时状态为 `closed`，不表示成功退出。极短命程序可能无法记录退出码。
- Kitty 实例和关闭记录的生命周期按包内 [README](../../README.md) 与 API 文档管理。关闭后的最终文字与 cells 可读，但不能再截图；异常终止 Kitty 可能丢失记录。旧实例在升级 Kitty 后需要重启。

## 约束

- 方法级 `timeout` 必须小于当前 `python_repl` 调用剩余时间，给读取和收尾留余量；超时不会关闭终端。
- macOS 官方 Kitty 0.49.2 在新建 OS window 中运行立即退出的程序可能崩溃；一次性命令用 bash，持续交互程序用 `open_window()`。
- 读取、输入、尺寸和生命周期的字段与错误见 [API](references/api.md)；TUI、shell、共享快照和跨 worker 接管示例见 [交互流程](references/patterns.md)。
