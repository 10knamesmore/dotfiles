# Terminal Use

Python SDK，在 Pi 的 `python_repl` 中控制 headless 终端和真实 Kitty 窗口。

| 后端             | 入口                                                                                     | 用途                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Pi headless 终端 | `terminal.launch()`、`terminal.list()`、`terminal.attach()`                              | 默认。Pi 会话拥有的 PTY + libghostty，用于 CLI、REPL、TUI 和自动化；不需要 Kitty 或显示器 |
| Kitty 桌面窗口   | `terminal.kitty.launch()`、`terminal.kitty.list_instances()`、`terminal.kitty.connect()` | 可见桌面窗口、人工接管、截图和 shell integration 命令追踪                                 |

默认后端要求 Pi Python worker 3.14+，支持 macOS 和 Linux。终端由 Pi 进程持有，Python worker 重启或切换会话树分支后仍可按 ID 重新 attach。

```python
import terminal_use as terminal

session = terminal.launch(["sh", "-c", "printf 'name: '; read name; echo \"Hello, $name\""])
session.read(wait_for={"contains": "name:"}, timeout=5)
session.send_text("Ada")
session.send_key("enter")
print(session.wait())
print(session.read()["text"])  # Hello, Ada
session.close()
```

`launch()` 启动 PTY 和 libghostty，在唯一终端中运行 `argv`；省略时运行默认 shell。`cols/rows` 默认 `120×40`，虚拟 cell 固定为 `8×16` 像素，供程序查询像素尺寸或翻译鼠标坐标。`env` 覆盖从 Python worker 继承的环境，并移除 `KITTY_*`、`PI_TERMINAL_FD` 和 Kitty 相关的 `TERM_PROGRAM`。

## 在 Pi 里使用 `/terminal`

`/terminal` 在底部面板列出当前 Pi 会话中 Agent 通过 `terminal.launch()` 启动的终端。用 `j`/`k` 或 `↓`/`↑` 选择，`l`、`Enter` 或 `→` 查看，`h`、`Esc` 或 `←` 收起。列表为空时可以留在面板等待 Agent 启动终端。

打开后先浏览输出，保留原有网格。按 `i` 接管后进入 `TERMINAL`，`Esc`、`Ctrl+C` 和粘贴都交给里面的程序。依次按 `Ctrl+\`、`Ctrl+N` 回到 `NORMAL`，再按 `Tab` 返回列表或按 `W` 收起面板。终端继续运行。`Ctrl+\` 后接 `Ctrl+O` 可以临时执行一个 Normal 命令。

| `NORMAL` 下的按键                 | 操作                                                             |
| --------------------------------- | ---------------------------------------------------------------- |
| `i`、`a`                          | 进入 `TERMINAL`，让程序使用面板的行列数                          |
| `h j k l`、`w b e`、`0`、`$`      | 按字符、行、词移动，跳到行首或行尾                               |
| `gg`、`Ctrl+U/D`、`Ctrl+B/F`、`G` | 到历史开头、滚动半页或整页、恢复实时跟随                         |
| `/`、`?`、`n`、`N`                | 向前或向后搜索，重复或反向查找                                   |
| `yy`、`yw`、`yiw`                 | 复制当前行、到下一词前、当前词                                   |
| `v`、`V`、`Ctrl+V`                | 按字符、整行或矩形选取。`y` 复制，`t` 引用到 Pi 草稿，`Esc` 取消 |
| `Esc`、`←`、`Tab`                 | 返回终端列表。`Esc` 优先取消搜索、选区、未完成的按键或高亮       |
| `W`                               | 收起面板                                                         |

浏览历史、搜索或选取时，面板保留一份静止的屏幕和历史快照，程序仍可输出。按 `G` 查看最新内容。进程退出后可以继续阅读。在列表中按两次 `x` 停止运行中的进程，按 `x` 移除已结束的终端。

面板和 `terminal_use` 使用同一个 PTY。双方都能继续操作，交接时先确认对方已停止输入。

## Headless 终端

- `terminal.list()` 返回当前 Pi 会话中的终端摘要，每项含 `id`；`terminal.attach(id)` 取得指定终端的 `Session`。
- `session.detach()` 只停用当前 Python 句柄。终端继续运行，可由其他句柄或之后的 Python worker 重新 attach；同一 Pi 会话在 `session_shutdown` 时清理全部 headless 终端。
- 自然退出保留最终屏幕。退出后仍可 `read()` 和 `history()`，也可以 `wait()` 取得退出状态，直到显式 `close()` 释放终端。`close()` 对运行中的终端先停止进程，再等待并释放；超时不会强制释放。
- `inspect()` 和 `read()` 的 `status` 字段包含 `running`、`exited`（`code`、`signal`）和 `error`（`error` 文本）三种形式。
- `read(wait_for=...)` 支持 `contains` 和 `regex`；`read(rect=...)` 裁剪区域；`cells=True` 返回按索引延迟解码的不可变共享内存行视图。
- 输入包括 `send_key`、`send_text`、`paste`、`write`、鼠标操作和 `scroll`，统一事件批处理通过 `input()`。另有 `resize()`、`signal()`、`wait()`、`history()`。
- headless 不提供 `focus()`、`screenshot()`、`wait_command()`、`command_output()` 和 `fit_grid()`。真实桌面、截图、人工接管和 shell 命令追踪使用 `terminal.kitty`。

## Kitty 桌面后端

使用 PATH 中的官方 `kitty` 和 `kitten`。截图需要 `kitten @ screenshot`。macOS 通过 Homebrew 安装和升级：

```bash
brew install --cask kitty
brew upgrade --cask kitty
```

- Linux 的 Kitty 包由 `dots install` 安装。
- `dots sync` 的 Python hook 安装 SDK；`dots.lua` 的 directory resource 管理 socket 目录 `~/.local/state/kitty`，持续将权限收敛到 `0700`，不管理其中的 socket。
- `dots.lua` 的 symlink resource 管理 `~/.local/share/terminal-use/bridge.py`，指向 SDK 的 Kitty watcher。
- 公共 Kitty 配置开启 socket-only IPC，地址为 `~/.local/state/kitty/control-{kitty_pid}.sock`。

从仓库根同步安装布局：

```bash
./dots.sh sync
```

SDK 不下载、编译或修改 Kitty。升级后，已经运行的旧实例需要重启才会使用新版本。

```python
session = terminal.kitty.launch(["nvim", "."], cwd="/path/to/project")
print(session.read()["text"])
session.focus()
display_image(session.screenshot())
```

`terminal.kitty.launch()` 创建新的 Kitty 实例、唯一 socket 和初始桌面窗口；`hidden=True` 可隐藏初始窗口，`focus()` 不负责取消隐藏。通过 `session.instance` 管理该 Kitty 实例，只有需要额外桌面窗口时才调用 `open_window()`。

macOS 的官方 Kitty 0.49.2 在新建 OS window 中运行立即退出的程序时可能触发原生崩溃。一次性命令用 bash，`open_window()` 用于持续交互程序。

### 截图

`session.screenshot()` 调用官方 `kitten @ screenshot`，返回目标终端分屏的 PNG bytes。它包含实际渲染的文字、图片与排版，可直接交给 `display_image()`。目标必须位于活动 tab 且未被布局隐藏；SDK 不会自动切换焦点或布局。

`read()` 只返回文字、cells、光标与模式，不提供源图片或 placement 导出。截图必须在窗口关闭前显式获取，关闭记录中只保留文字与 cells。

## 代码结构

```text
src/terminal_use/
  headless.py         Pi headless 会话：启动、attach、读取、输入、尺寸、信号与生命周期
  cells.py            共享内存 cell 行视图，按索引延迟解码
  channel.py          Python worker 与 Pi 终端所有者之间的 JSON Lines 通道
  common.py           输入事件与两个后端共用的 Session 行为
  models.py           终端区域坐标 Rect
  kitty.py            Kitty 实例发现、连接、启动与窗口创建
  kitty_session.py    Kitty 窗口的读取、输入、等待与生命周期 API
  transport.py        调用 Kitty 自带 kitten remote-control client
  bridge.py           在 Kitty 进程内读取屏幕、编码输入、记录关闭事件
```

## 生命周期与状态

### Headless

- 终端由 Pi 进程持有，不属于 Python worker。worker 重启、cell 取消或变量丢弃后，用 `terminal.list()` 查看并 `terminal.attach(id)` 找回。终端 ID 在同一个 Pi 会话内保持稳定。
- 同一 Pi 会话退出时清理全部 headless 终端。切换到其他 Pi 会话后不能找回原会话的终端。
- `status` 对应初始子进程的退出或 PTY 错误。shell 内后续命令的退出不会改变 shell 的 `running` 状态；等待命令结果时读取程序自己的完成文字或提示符。
- `wait()` 只等状态离开 `running`，超时不杀进程；`close()` 停止仍在运行的进程，等待退出并释放会话。自然退出后终端仍占用 Pi 会话资源，直到 `close()`。`close()` 超时则不释放，可稍后重试或继续读取。
- `read()` 的 `status` 可能为 `{"kind":"running"}`、`{"kind":"exited","code":int|null,"signal":int|null}` 或 `{"kind":"error","error":str}`。`error` 表示读取 PTY 等运行错误，同样使终端进入已结束状态。
- 不提供原始 PTY 输出、reader drain 状态或 shell integration 命令序号。

### Kitty

- 实例由 socket 定位，连接后获得 Kitty 进程内的唯一实例 ID；终端由实例 ID 与 window ID 定位。窗口 ID 仅在一个实例内有意义。
- `detach()` 仅停用 Python 句柄；`close()` 明确关闭 Kitty window。
- 全局 watcher 为窗口保存最终文字与 cells。关闭记录位于 `~/.local/state/terminal-use/<instance-id>/<window-id>.json`；包含终端内容，应按用户数据管理。SDK 不自动删除这些记录。
- `wait()` 等待窗口关闭，超时不杀进程。Kitty 报告退出状态时返回 `exited` 和退出码/信号；没有报告时返回 `closed`，不推断退出成功。极短命程序的退出码可能无法被 watcher 捕获。进程可能已退出而后台程序仍持有终端，窗口关闭和主进程退出是两个事件。
- `wait_command()` 使用 shell integration 的命令序号与退出状态，仅适用于启用了 shell integration 的 shell 命令。
- 连接需要正在运行的 Kitty。已有 Session 可以在 Kitty 退出后读取其已保存的最终快照；跨 worker 重连适用于仍运行的实例。异常终止 Kitty 可能丢失关闭记录。
- Kitty 不提供 headless 的共享内存懒解码 cells；其 `cells=True` 返回普通的逐格字典列表，也不暴露原始 PTY 输出、raw offset、reader drain 或 emulator generation 状态。
- SDK 启动的 Kitty 将诊断写入 `~/.local/state/terminal-use/control-<socket-id>.log`。

完整 API 与交互流程见 [skill](skills/terminal-use/SKILL.md)。
