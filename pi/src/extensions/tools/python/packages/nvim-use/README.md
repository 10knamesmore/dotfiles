# Neovim Use

`nvim-use-sdk` 在 Pi 的持久 Python worker 内连接已有 Neovim。Python 导入名为 `nvim_use`；编辑器 API 使用原生 `pynvim`，LSP 复用 Neovim 已运行的 clients。

## 选择 Neovim 实例

在 Pi 的 `python_repl` 中，`nvim.current()` 连接当前与 Pi 界面配对的 Neovim：

```python
import nvim_use as nvim

editor = nvim.current()
print(editor.run(lambda nv: nv.current.buffer.name))
print(editor.lsp.clients())
```

未配对时，`current()` 抛出 `ConnectionError`。任何 Pi 会话（包括 Subagent）都可以直接列出本机同一用户下已启动 `pi-bridge` 且响应查询的实例：

```python
import nvim_use as nvim

for info in nvim.instances():
    print(info.instance_id, info.cwd, info.current_file, info.paired_session_id)
```

从输出中选出目标，把下面的 ID 换成完整的 `instance_id`：

```python
editor = nvim.instance("12345-1A2B3C4D")
print(editor.run(lambda nv: nv.current.buffer.name))
```

`instances()` 每次返回一组 `InstanceInfo` 快照。除了上面四个字段，还可以用 `pid`、`rex_block` 和 `workspace_roots` 区分实例。`paired_session_id` 是与界面配对的 Pi 会话 ID，未配对时为 `None`。

一个 worker 可以同时连接多个实例。多个 worker 也可以读写同一个实例，能看到彼此对未保存 buffer 的修改。按 ID 连接不改变任何界面配对。

## 配对和断开

Pi 界面和 Neovim 仍然一对一配对，用于同步光标、状态栏和快捷键发送的上下文。同一 Rex tab、同一主机只有一个 Pi 和一个可用 Neovim 时可自动配对。

| 操作                         | 影响                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------- |
| Pi `/nvim`                   | 选择配对实例。新 cell 中的 `current()` 跟随新配对，已有 `editor` 仍指向原实例 |
| Neovim `:PiConnection`       | 查看界面配对和所有已连接的 Python worker                                      |
| Neovim `:PiDisconnect`       | 解除界面配对，保留 Python 连接                                                |
| Python `editor.disconnect()` | 只断开本 worker 到该实例的连接，保留界面配对和其他连接                        |

同一 worker 的 `current()` 和 `instance(id)` 访问同一实例时复用活连接。连接关闭后重新调用即可重连，并需重新获取原生对象。Neovim 重启后会生成新的实例 ID。

## 接口

| 入口                                                                                     | 行为                                             |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `current(timeout=10)`                                                                    | 连接当前 cell 的界面配对实例                     |
| `instances()`                                                                            | 查询本机实例快照，跳过已退出或查询超时的实例     |
| `instance(instance_id, timeout=10)`                                                      | 按完整实例 ID 复用或建立连接；`timeout` 用于建连 |
| `editor.run(callback, timeout=30)`                                                       | 同步 callback 接收原生 `pynvim.Nvim`             |
| `editor.lua(code, *args, timeout=30)`                                                    | 原生 `nvim_exec_lua`                             |
| `editor.command(command, timeout=30)`                                                    | 原生 Ex command                                  |
| `editor.on_notification(handler)`                                                        | 注册原生通知回调；`None` 清除                    |
| `editor.lsp.clients()`                                                                   | client ID、workspace、编码、能力、buffers        |
| `editor.lsp.request(method=..., client_id=..., params=..., timeout=30)`                  | 任意标准／扩展 LSP 请求，返回原生结果            |
| `editor.lsp.request(method=..., buffer=..., editor_position=..., params=...)`            | 从编辑器位置构造请求，`params` 补充方法字段      |
| `editor.lsp.position_params(method=..., buffer=..., editor_position=..., client_id=...)` | 单独返回 `{client_id, params}`                   |
| `editor.lsp.notify(client_id=..., method=..., params=...)`                               | 原生 LSP notification                            |
| `editor.lsp.open_document(client_id=..., uri=...)`                                       | 后台加载并附着指定 client，返回 buffer ID        |
| `editor.lsp.execute_command(client_id=..., command=..., buffer=..., timeout=30)`         | 执行客户端或服务端 LSP Command                   |
| `editor.disconnect()`                                                                    | 断开本 worker 到该实例的连接                     |

超时单位是秒。LSP 参数的 `line` / `character` 使用原生 0-based 坐标和 client 编码。`editor_position` 使用 pynvim 光标的 `(1-based row, 0-based UTF-8 byte column)`。

`run()` 的原生对象留在该连接的 RPC 线程使用。callback 可以返回普通数据，或保留 handle 供同一连接的后续 callback 使用。`nvim.current()`、`nvim.instance()`、`editor` 和 `editor.lsp` 方法在 cell 主线程调用。

LSP 错误抛出 `LspError`，原始 ResponseError 保存在 `.response`。LSP 超时或中断取消请求并保留连接。原生 callback 超时或中断会关闭连接；已经执行的操作保留。执行任意阻塞 Python callback 时，Pi worker 的外层超时负责终止无法退出的线程。

## 运行时数据与生命周期

- Linux：`$XDG_RUNTIME_DIR/pi-nvim/<instance-id>.json`。
- macOS：`$TMPDIR/pi-nvim/<instance-id>.json`。
- `instances()` 从登记目录读取实例，用短连接查询当前文件、工作目录、LSP 工作区和配对状态。按 ID 连接只读取目标的登记文件。
- 每个 `execute` 请求的 `neovim` 字段是界面配对的实例 ID，未配对时为 `null`。
- worker 用实例 ID、Pi 会话 ID、工作目录和进程 PID 发起 RPC 握手。Neovim 校验实例 ID，按 RPC channel 分别跟踪各 worker 的操作和 LSP 请求。
- Python 正常退出时通过 `atexit` 断开本 worker 的所有连接。

Python 日志：`NVIM_USE_LOG`，默认系统临时目录的 `nvim-use-<worker-pid>.log`。Neovim 日志：`stdpath('state')/pi-nvim.log`。日志记录连接、操作结果、耗时和错误类别，不记录正文或 LSP payload。

## 安装与验证

本包作为 editable 本地依赖安装到 Python worker 的 uv 环境。仓库根运行：

```sh
uv sync --project pi/src/extensions/tools/python --locked
uvx ty check --python pi/src/extensions/tools/python/.venv/bin/python pi/src/extensions/tools/python/packages/nvim-use/src/nvim_use
pnpm --dir pi run typecheck
stylua --check tree/home/.config/nvim/lua/builtins/pi-bridge/lua/pi_bridge
```

Pi `/reload` 后新 worker 加载包与 skill。Neovim 重启加载 bridge 和 lualine 组件。

使用流程与原生操作示例见 [skill] 和 [操作示例]。

[skill]: skills/nvim-use/SKILL.md
[操作示例]: skills/nvim-use/references/operations.md
