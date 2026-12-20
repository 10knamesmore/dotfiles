# 交互流程

## Headless TUI 与提示等待

```python
import terminal_use as terminal

session = terminal.launch(["some-interactive-program"], cwd="/path/to/project")
print(session.read(wait_for={"contains": "ready>"}, timeout=5)["text"])
session.send_text("hello")
session.send_key("enter")
print(session.read(wait_for={"contains": "hello"}, timeout=5)["text"])
print(session.inspect()["status"])
session.close()
```

`"ready>"` 应换成目标程序实际输出的提示。输入后读取程序自己的提示或状态变化；不要用固定 sleep 代替条件等待。只在确实要结束程序时调用 `session.close()`。

## Headless shell 与自然退出

```python
session = terminal.launch(
    ["sh", "-c", "printf 'name: '; read name; printf 'hello %s\\n' \"$name\""]
)
session.read(wait_for={"contains": "name:"}, timeout=5)
session.paste("Ada")
session.send_key("enter")
outcome = session.wait(timeout=5)
print(outcome["status"])       # {"kind":"exited","code":0,"signal":null}
print(session.read()["text"])  # 自然退出后的最终屏幕
session.close()                # 显式释放 Pi 会话中的终端
```

`wait()` 等待初始子进程退出，超时不杀进程。shell 内执行的命令结束时 shell 仍为 `running`，此时改用 `read(wait_for={"contains": marker})` 等待命令输出的独特标记。自然退出后终端仍可读取，直到 `close()`。

## 跨 Python worker 或会话树分支重新 attach

```python
sessions = terminal.list()
print([(item["id"], item["pid"], item["status"]) for item in sessions])
session = terminal.attach(sessions[0]["id"])
print(session.inspect())
```

worker 重启或切换会话树分支后，旧变量丢失，终端仍在同一 Pi 会话中。先通过 `terminal.list()` 确认目标，再按 `id` attach；不同 Pi 会话之间不能恢复终端。`detach()` 只停用当前句柄，供其他句柄继续操作。

## Headless cells 与鼠标

```python
print(session.resize(cols=100, rows=30))
screen = session.read(cells=True)
print(screen["full_size"])
cell = screen["cells"][4][12]
print(cell["text"], cell["foreground"])
session.click(col=12, row=4)
```

`cells=True` 返回按索引和切片延迟解码的共享内存快照。坐标来自当前网格，使用 0 基列/行；PTY 像素尺寸按 `8×16` 虚拟 cell 报告。程序启用鼠标报告时输入才产生事件。

## Kitty 桌面接管与截图

```python
session = terminal.kitty.launch(["nvim", "."], cwd="/path/to/project")
session.focus()  # 展示给用户接管
screen = session.read(cells=True)
print(screen["text"])
png = session.screenshot()
display_image(png)
```

截图包含目标分屏实际渲染的文字和图片。目标必须位于活动 tab 且未被布局隐藏；需要切换时显式 `focus()`。`terminal.kitty.launch(..., hidden=True)` 可隐藏初始窗口，`focus()` 不取消隐藏。截图返回后不随后续重绘变化；保存文件使用 `Path("/tmp/terminal.png").write_bytes(png)`。返回 Agent 后重新读取屏幕，不根据旧快照继续发送坐标输入。

## Kitty shell 命令与退出状态

```python
session = terminal.kitty.launch(cwd="/path/to/project")
command = session.inspect()["command"]
sequence = command["sequence"] if command is not None else 0
session.send_text("make")
session.send_key("enter")
outcome = session.wait_command(after=sequence, timeout=30)
print(outcome)
print(session.command_output())
```

`wait_command` 使用 shell integration；它不会把命令回显或已经存在的提示符当成完成。`session.wait()` 等待整个终端窗口关闭。直接在新的独立 Kitty 窗口运行程序时：

```python
job = terminal.kitty.launch(["some-interactive-program"])
job.send_text("answer")
job.send_key("enter")
print(job.wait(timeout=10))
print(job.read()["text"])  # 关闭前保存的最终画面
```

## Kitty 跨 Python worker 重连

```python
instances = terminal.kitty.list_instances()
print([(item["pid"], item["socket"]) for item in instances])
kitty = terminal.kitty.connect(socket=instances[0]["socket"])
print(kitty.list_windows())
session = kitty.attach(window_id=42)
```

worker 重启不会关闭 Kitty。先确认实例与窗口，不把不同实例中的同一个数字 ID 当成同一终端。

## 尺寸与输入

```python
import terminal_use as terminal

session = terminal.launch(["some-interactive-program"])
print(session.resize(cols=120, rows=40))
print(session.read()["full_size"])
session.click(col=12, row=4)
```

Headless 的 `resize()` 精确调整 PTY 与网格。Kitty 的窗口管理器可能改变实际尺寸；Kitty 的 `fit_grid()` 或 `allow_font_resize=True` 会改变整个桌面窗口共享的字号，只有接受该影响时才使用。
