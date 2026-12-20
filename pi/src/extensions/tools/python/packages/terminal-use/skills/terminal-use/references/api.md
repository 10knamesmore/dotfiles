# Terminal Use API

```python
import terminal_use as terminal
```

默认后端是 Pi 会话拥有的 headless PTY + libghostty，要求 Pi Python worker 3.14+，支持 macOS 与 Linux；不需要 Kitty、kitten 或显示器。真实桌面 Kitty 窗口通过 `terminal.kitty` 访问，要求 PATH 中有官方 `kitty` 与 `kitten`。

## Headless 终端

### 启动与发现

```python
terminal.launch(
    argv: Sequence[str] | None = None,
    *, cwd: str | None = None,
    env: dict[str, str] | None = None,
    cols: int = 120, rows: int = 40,
) -> Session
terminal.list() -> list[dict]
terminal.attach(id: str) -> Session
```

- `launch()` 在 Pi 进程中创建 PTY 与 libghostty 终端并运行 `argv`；省略时运行默认 shell（`$SHELL` 或 `/bin/sh`）。`argv` 必须是非空参数序列，不能是字符串。
- `cwd` 相对 Python 会话目录解析；省略时使用当前目录。`env` 在 Python worker 环境上覆盖指定变量，并移除 `KITTY_*`、`PI_TERMINAL_FD` 和 Kitty 相关的 `TERM_PROGRAM`；终端设置 `TERM=xterm-256color` 与 `COLORTERM=truecolor`。
- `cols`、`rows` 为正的 16 位整数，默认 `120×40`。虚拟 cell 固定为 `8×16` 像素，PTY 像素尺寸随之报告，鼠标坐标按同一网格换算。
- `list()` 返回当前 Pi 会话中的终端摘要，每项包含 `id`、`pid`、`argv`、`cwd`、`cols`、`rows`、`status` 和 `closed`。`attach(id)` 对仍存在的终端返回新 `Session`；未知 ID 报错。
- 终端属于 Pi 会话，不属于 Python worker。worker 重启或会话树切分支重建 worker 后，用 `list()` 和 `attach(id)` 找回原终端；同一 Pi 会话在 `session_shutdown` 时清理全部 headless 终端。

### Session 身份与状态

```python
session.id
session.pid
session.closed
session.inspect() -> dict
session.detach() -> None
```

`inspect()` 返回：

| 字段            | 含义                                             |
| --------------- | ------------------------------------------------ |
| `id`            | 终端 ID，在同一个 Pi 会话内跨 Python worker 稳定 |
| `pid`           | 初始子进程 PID                                   |
| `argv`          | 启动命令参数列表                                 |
| `cwd`           | 启动目录                                         |
| `cols` / `rows` | 当前网格行列                                     |
| `status`        | 当前运行或结束状态，见下文                       |
| `closed`        | `status["kind"]` 是否不为 `running`              |

`status` 有三种形式：

```python
{"kind": "running"}
{"kind": "exited", "code": int | None, "signal": int | None}
{"kind": "error", "error": str}
```

`status` 对应初始子进程。shell 内运行的其他命令退出不会改变 shell 的 `running` 状态。`error` 表示读取 PTY 等运行错误，也视为终端已结束。`closed` 只表示状态已离开 `running`；自然退出的终端在显式 `close()` 前仍保留在 Pi 会话和 `list()` 中。

`detach()` 只停用当前 Python 句柄，终端及其他句柄继续存在。可用 `terminal.attach(session.id)` 取得新句柄。

### 读取

```python
session.read(
    *, rect=None, wait_for: dict[str, str] | None = None,
    timeout: float = 0.0, trim_trailing_spaces: bool = True,
    cells: bool = False,
) -> dict
```

- `rect` 接受 `terminal.Rect(x, y, width, height)`、同字段 dict 或四元素 tuple/list。坐标非负、宽高为正，超出实际网格的部分裁剪。
- `wait_for` 恰好包含非空 `contains` 或 `regex`，匹配 `rect` 内文字；必须提供正 `timeout`。无 `wait_for` 时 `timeout` 必须为 0。匹配已有文字会立即返回；瞬时输出可能在两次快照间被覆盖。
- 等待超时返回最后一次快照，`wait["timed_out"]` 为 `True`。若终端在匹配前进入非 `running` 状态，返回最终屏幕，`wait["matched"]` 与 `wait["timed_out"]` 都为 `False`。
- 自然退出后仍可读取最终屏幕，直到显式 `close()`；`close()` 或 `detach()` 后调用 `read()` 会报错。

返回字段：

| 字段                 | 含义                                                                    |
| -------------------- | ----------------------------------------------------------------------- |
| `session_id`         | 终端 ID                                                                 |
| `full_size`          | 完整网格 `{"cols": int, "rows": int}`                                   |
| `rect`               | `requested` 与 `effective` 两个 rectangle                               |
| `lines` / `text`     | 行数组及用换行连接的文字                                                |
| `cursor`             | 完整网格中的 `x/y/visible`；另有 `inside_rect`、`relative_x/relative_y` |
| `alternate_screen`   | 是否处于备用屏幕                                                        |
| `application_cursor` | 应用光标键模式                                                          |
| `bracketed_paste`    | 应用粘贴模式                                                            |
| `cells`              | `cells=True` 时为行视图列表；未请求为 `None`                            |
| `status`             | 当前状态                                                                |
| `wait`               | `matched`、`timed_out`、`pattern_supplied`                              |

`lines/text` 按终端当前活动屏幕读取，不跟随向上滚动历史的位置。宽字符 continuation 不出现在文本中；被 `rect` 裁掉一半的宽字符仍占一个 cell。

`cells=True` 返回 `list[CellRow]`，行数为 `effective["height"]`，每行长度为 `effective["width"]`。`CellRow` 支持 `len()`、按整数索引和切片访问，返回 cell 字典时按需解码：

```python
screen = session.read(cells=True)
cell = screen["cells"][y][x]
row_cells = screen["cells"][y][x:x + 3]
```

cell 来自不可变共享内存快照，后续终端输出不会修改已返回的快照；每次 `read()` 生成新快照。单元格字典包含：

```python
{
    "text": str,
    "wide": bool,
    "wide_continuation": bool,
    "foreground": CellColor,
    "background": CellColor,
    "bold": bool,
    "dim": bool,
    "italic": bool,
    "underline": bool,
    "inverse": bool,
}
```

颜色为 `{"kind":"default"}`、`{"kind":"indexed","index":int}` 或 `{"kind":"rgb","red":int,"green":int,"blue":int}`。颜色属性未应用 `inverse`。

### 历史

```python
session.history(*, ansi: bool = False) -> str
```

返回当前屏幕与保留的 scrollback，软换行合并为逻辑行。`ansi=True` 保留格式化转义序列。自然退出后仍可读取，显式 `close()` 后报错。headless 不提供 `command_output()` 和原始 PTY 输出。

### 输入

```python
session.send_text(text: str) -> None
session.send_key(*keys: str) -> bool
session.paste(text: str) -> None
session.write(data: bytes) -> None
session.input(events: Sequence[dict], *, delay: float = 0.0) -> list[bool]
```

按键使用 US 基础键位，支持命名的导航/编辑/功能键和修饰键 `ctrl/shift/alt/super`。键名忽略大小写，`"A"` 与 `"a"` 相同；大写用 `("shift", "a")`。导航键支持修饰键，例如 `("ctrl", "left")`、`("shift", "tab")`。终端按当前应用键盘模式编码；事件未产生输入时对应布尔值为 `False`。进程退出后发送输入报错。

`paste` 按当前 bracketed paste 模式编码：开启时用 bracketed 序列包裹，两种模式都会把 NUL、ESC、DEL 等不安全控制字节替换为空格，未开启 bracketed paste 时换行转为回车。`write` 发送原始输入字节，终端 line discipline 仍可能处理这些字节。这些操作都只提交输入；返回值表示是否向 PTY 排入字节，程序是否处理需通过后续读取判断。

事件：

```python
{"kind": "key", "keys": ["ctrl", "c"]}
{"kind": "text", "text": "hello"}
{"kind": "paste", "text": "multi\nline"}
{"kind": "raw", "data": b"\x03"}
{"kind": "mouse", "action": "press", "col": 12, "row": 4, "button": "left"}
```

输入先解析全部事件再提交。`delay` 单位为毫秒，在相邻事件间等待；首尾不等待。该操作不提供整批 PTY write 原子性。

### 鼠标

```python
session.click(*, col, row, button="left", modifiers=()) -> list[bool]
session.mouse_down(*, col, row, button="left", modifiers=()) -> bool
session.mouse_up(*, col, row, button="left", modifiers=()) -> bool
session.mouse_move(*, col, row, button=None, modifiers=()) -> bool
session.scroll(*, col, row, direction, steps=1, modifiers=()) -> bool
```

坐标为完整网格的 0 基列/行，越界报错。按钮为 `left/middle/right`，滚轮方向为 `up/down/left/right`；拖动时每次 move 显式带 button。终端按应用有效鼠标模式和 `8×16` 虚拟 cell 编码，未启用相应事件时返回 `False`。`click` 返回按下和松开的两个结果。

混合事件的 mouse `action` 为 `press/release/move/scroll`。所有事件带 `col/row`；press/release 带 button，move 可带 button，scroll 带 direction 与可选 steps。可用 modifiers 为 `ctrl/shift/alt/super`。

### 尺寸、信号与生命周期

```python
session.resize(*, cols: int, rows: int) -> dict
session.signal(signal_name: str | int, *, target="foreground") -> None
session.wait(*, timeout: float = 5.0) -> dict
session.close(*, timeout: float = 5.0) -> dict
```

`resize` 同步调整 PTY 与 libghostty 网格，`cols/rows` 为正的 16 位整数；返回 `{"requested":{"cols":...,"rows":...},"actual":{...}}`，headless 的 `actual` 等于请求值。没有字体缩放或 `fit_grid()`。

`signal` 接受大小写不敏感、可带 `SIG` 前缀的名称（如 `"int"`、`"SIGTERM"`）或信号整数。`target`：

- `foreground`：控制终端当前前台进程组。
- `process`：终端初始子进程。
- `process_group`：初始子进程所属进程组。

进程已退出后发送信号报错。

`wait` 等待状态离开 `running`，返回 `{"closed": bool, "timed_out": bool, "status": status}`；已经 `exited` 或 `error` 时立即返回。超时不杀进程，也不释放终端。`wait` 不提供 shell 命令退出状态追踪。

`close()` 向仍在运行的初始进程组发送 `SIGKILL`，然后等待退出。超时返回 `closed=False`、`timed_out=True`，停止信号已发出，可稍后再次 `close()` 释放。进程已退出时，`close()` 释放终端并返回退出状态。释放后 `read()`、`history()`、输入、尺寸和信号等操作报错，调用关闭的句柄仍可用 `inspect()`、`closed`、`wait()` 与 `close()` 查看最后记录；`list()` 不再包含该终端，不能用已释放的 ID 重新 attach。

## Kitty 后端

### 实例

```python
terminal.kitty.list_instances() -> list[dict]
terminal.kitty.connect(*, socket: str | None = None, timeout: float = 10.0) -> KittyInstance
terminal.kitty.launch(
    argv: Sequence[str] | None = None,
    *, cwd: str | None = None,
    cols: int = 120, rows: int = 40,
    hidden: bool = False, timeout: float = 20.0,
) -> Session
```

- 发现目录：`~/.local/state/kitty/control-*.sock`。每项包含 `socket`、`id`、Kitty `pid` 和 `windows`。连接失败会报错，不自动切换实例。
- `connect()` 未给 socket 时读取 `KITTY_LISTEN_ON`；缺少该变量时显式传地址或使用 `launch()`。
- `launch()` 使用 PATH 中的 Kitty 创建独立进程、唯一 socket 和一个初始桌面窗口；在其中运行 `argv`，省略时运行默认 shell。返回前等待 socket 可用并连接初始终端，返回其 `Session`；通过 `session.instance` 获取实例。启动超时不关闭已经启动的应用。
- `hidden=True` 使用 Kitty 的 `--start-as=hidden` 隐藏初始桌面窗口；默认显示。直接通过返回的 `Session` 操作终端。`focus()` 不负责取消隐藏，`session.instance.open_window()` 仍会新建可见桌面窗口。
- 实例属性：`socket`、`id`、`pid`。终端窗口内的子进程 PID 与实例 PID 不同。
- transport timeout 限定每次 IPC 调用；操作失败抛 `RuntimeError`，进程调用超时抛 `subprocess.TimeoutExpired`。

```python
kitty.list_windows() -> list[dict]
kitty.attach(window_id: int) -> Session
kitty.open_window(argv=None, *, cwd=None, env=None, title=None, cols=None, rows=None) -> Session
kitty.open_tab(argv=None, *, cwd=None, env=None, title=None, cols=None, rows=None) -> Session
kitty.open_split(argv=None, *, cwd=None, env=None, title=None, cols=None, rows=None) -> Session
```

`argv` 是非空程序参数序列；省略时使用 Kitty 默认 shell。`env` 在 Kitty 的子进程环境上覆盖变量，不复制 Python worker 的完整环境。`cwd` 相对 SDK 当前目录解析。窗口列表包含窗口/标签/桌面窗口 ID、标题、行列、工作目录、子进程与前台进程信息，不返回环境变量。

`open_window` 新建桌面窗口；`open_tab` 与 `open_split` 在实例的当前活动位置创建。`cols/rows` 必须同时提供，是近似尺寸请求。窗口 ID 只在一个实例内有意义。

### Session 身份与元数据

```python
session.instance       # KittyInstance
session.window_id      # Kitty window ID
session.id             # "<instance-id>:<window-id>"
session.pid            # 窗口最初启动的子进程 PID
session.closed         # 是否已记录窗口关闭
session.inspect() -> dict
```

`inspect()` 包含 Kitty 窗口元数据，并增加：

| 字段                      | 含义                                          |
| ------------------------- | --------------------------------------------- |
| `session_id`              | 完整终端标识                                  |
| `os_window_id` / `tab_id` | 所属桌面窗口与标签                            |
| `rows` / `cols`           | 实际行列                                      |
| `cell_size`               | 实际像素宽高 `{"width": int, "height": int}`  |
| `font_size`               | 桌面窗口共享字号，单位 pt                     |
| `closed`                  | 是否已记录关闭                                |
| `status`                  | 窗口运行、已关闭或已知退出状态，见下文        |
| `command`                 | shell integration 命令状态，未记录时为 `None` |

命令状态：

```python
{"sequence": 1, "running": False, "command": "make", "exit_code": 0}
```

`sequence` 在每次收到命令开始事件时递增，仅对当前窗口有效。连接到正在执行的已有命令时，可能缺少此前的开始事件。

Kitty 退出状态：

```python
{"kind": "running"}
{"kind": "closed"}  # 窗口关闭，但 Kitty 未报告退出码
{"kind": "exited", "exit_code": int | None, "signal": int | None}
```

### 读取、截图与命令输出

`session.read()` 的参数和返回字段与 headless 的 `read()` 相同，另含 `window_id` 和 `cell_size`；`status` 使用上面的 Kitty 形式。Kitty 的 `cells=True` 返回普通的逐格字典行列表，cell 字段与 headless 相同。等待超时时返回最后取得的快照；若连首次快照都未能在时限内取得，则抛 `subprocess.TimeoutExpired`。

```python
session.screenshot() -> bytes

png = session.screenshot()
display_image(png)
```

调用官方 `kitten @ screenshot --match id:<window-id>`，返回该分屏实际渲染的 PNG。目标必须仍存在、位于活动 tab，且未被布局隐藏；不满足时 Kitty 返回错误。SDK 不自动切换焦点或布局，不自动保存文件。返回的 bytes 可用 `Path(...).write_bytes(png)` 保存。截图包含文字、图片与实际排版，不受 `read(rect=...)` 影响。Kitty 不提供源图片或 placement 导出，关闭记录只保留文字与 cells。

```python
session.history(*, ansi: bool = False) -> str
session.command_output(*, ansi: bool = False) -> str
```

`history` 返回当前屏幕与 Kitty 保留的 scrollback。`command_output` 返回 shell integration 识别的最近命令输出。两者要求窗口仍存在；关闭后可读的是保存的最终屏幕。

### 输入、尺寸与焦点

Kitty 的 `send_text`、`send_key`、`paste`、`write`、`input` 和鼠标 API 与上文 headless 的输入接口相同；`paste` 在 bracketed paste 模式开启时包裹并清理嵌套终止序列，否则发送原文。按键按其当前应用键盘模式编码，鼠标坐标使用实际完整网格的 0 基列/行，Kitty 使用实际 `cell_size` 翻译像素坐标。未启用相应鼠标报告时返回 `False`。

```python
session.focus() -> None
session.resize(*, cols, rows, allow_font_resize=False) -> dict
session.fit_grid(*, min_cols, min_rows, min_font_size=8.0) -> dict
```

`focus()` 把目标窗口带到前台供人工接管；它不取消 `hidden` 启动的隐藏状态，也不影响 `read()`。

`resize` 请求近似尺寸：单终端 tab 调整桌面窗口，多终端 tab 调整分屏布局。返回 `{"requested":{"cols":...,"rows":...},"actual":{...}}`。窗口管理器可限制尺寸，尺寸不一致不算调用失败。

`allow_font_resize=True` 允许在尺寸不足时缩小共享字号。`fit_grid` 保持窗口大小，最多三次缩小字号，不低于 `min_font_size`；返回实际网格、字号与 `fits`。两者的字号变化影响整个 OS window。

### 信号、等待、关闭与记录

```python
session.signal(signal_name, *, target="foreground") -> None
session.wait(*, timeout=5.0) -> dict
session.wait_command(*, after: int, timeout=5.0) -> dict
session.close(*, timeout=5.0) -> dict
session.detach() -> None
```

信号名称大小写不敏感，可带 `SIG` 前缀；`target` 与 headless 相同（`foreground`、`process`、`process_group`）。

`wait` 等待关闭记录，返回 `{"closed": bool, "timed_out": bool, "status": ...}`。超时不杀进程。只有 Kitty 明确报告进程退出时才返回 `exited` 及退出码/信号，`closed` 不表示成功退出。极短命进程可能在 watcher 观察之前退出；需要 shell 命令退出码时使用 `wait_command`。

`wait_command` 等待 sequence 大于 `after` 的 shell 命令结束，返回 `completed/timed_out/command`。调用前记录序号，再发送命令；要求 shell integration。

`close` 显式请求 Kitty 关闭窗口，再等待关闭事件；重复关闭已记录窗口不会重复发送请求。关闭后的 `inspect/read` 使用最终记录。记录位于 `~/.local/state/terminal-use/<instance-id>/<window-id>.json`，包含终端内容；SDK 不自动删除记录。异常终止 Kitty 可能丢失记录。

`detach` 停用当前 Python 句柄，不关闭窗口；其他句柄不受影响。重新使用时 `kitty.attach(window_id=...)`。Kitty 没有解释器退出清理，也不通过 context manager 自动关闭。headless 的显式 `close()` 语义与 Kitty 不同，按各自章节区分。
