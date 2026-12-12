# Neovim Use

`nvim-use-sdk` 在 Pi 的持久 Python worker 内连接已有 Neovim。Python 导入名为 `nvim_use`；编辑器 API 使用原生 `pynvim`，LSP 复用 Neovim 已运行的 clients。

## 使用

Pi 会话与 Neovim 实例一对一配对。同一 Rex tab 的同一主机上只有一个 Pi 和一个可用 Neovim 时，Pi 自动配对。也可在 Pi 执行 `/nvim` 选择实例。在 Neovim 执行 `:PiConnection` 查看配对和连接状态，执行 `:PiDisconnect` 解除整个配对。

在 `python_repl` 中调用 `nvim.current()`，worker 首次使用时直连配对的 Neovim：

```python
import nvim_use as nvim

editor = nvim.current()
print(editor.run(lambda nv: nv.current.buffer.name))
print(editor.lsp.clients())
```

每个 cell 开始时，worker 接收 Pi 当前的配对。后续 cell 可再次调用 `nvim.current()`：同一配对复用活连接，连接已关闭时重新建立。解除或更换配对后，旧 `editor` 和原生对象失效。即使重新配对同一实例，也要重新获取 `editor`、buffer 和 LSP client 信息。若当前未配对，先在 Pi 执行 `/nvim`，再在新 cell 中调用 `nvim.current()`。

## 接口

| 入口                                                                                     | 行为                                                                   |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `current(timeout=10)`                                                                    | 复用或建立当前配对的 agent 连接；`timeout` 用于建连                    |
| `editor.run(callback, timeout=30)`                                                       | 同步 callback 接收原生 `pynvim.Nvim`                                   |
| `editor.lua(code, *args, timeout=30)`                                                    | 原生 `nvim_exec_lua`                                                   |
| `editor.command(command, timeout=30)`                                                    | 原生 Ex command                                                        |
| `editor.on_notification(handler)`                                                        | 注册原生通知回调；`None` 清除                                          |
| `editor.lsp.clients()`                                                                   | client ID、workspace、编码、能力、buffers                              |
| `editor.lsp.request(method=..., client_id=..., params=..., timeout=30)`                  | 任意标准／扩展 LSP 请求，返回原生结果                                  |
| `editor.lsp.request(method=..., buffer=..., editor_position=..., params=...)`            | 从编辑器位置构造请求，`params` 补充方法字段                            |
| `editor.lsp.position_params(method=..., buffer=..., editor_position=..., client_id=...)` | 单独返回 `{client_id, params}`                                         |
| `editor.lsp.notify(client_id=..., method=..., params=...)`                               | 原生 LSP notification                                                  |
| `editor.lsp.open_document(client_id=..., uri=...)`                                       | 后台加载并附着指定 client，返回 buffer ID                              |
| `editor.lsp.execute_command(client_id=..., command=..., buffer=..., timeout=30)`         | 执行客户端或服务端 LSP Command                                         |
| `editor.disconnect()`                                                                    | 关闭 Python worker 的 agent 连接，保留 Pi 配对、Neovim、buffers 和 LSP |

超时单位是秒。LSP 参数的 `line` / `character` 使用原生 0-based 坐标和 client 编码。`editor_position` 使用 pynvim 光标的 `(1-based row, 0-based UTF-8 byte column)`。

`run()` 的原生对象留在该连接的 RPC 线程使用。callback 可以返回普通数据，或保留 handle 供同一连接的后续 callback 使用。`nvim.current()`、`editor` 和 `editor.lsp` 方法在 cell 主线程调用。

LSP 错误抛出 `LspError`，原始 ResponseError 保存在 `.response`。LSP 超时或中断取消请求并保留连接。原生 callback 超时或中断会关闭连接；已经执行的操作保留。执行任意阻塞 Python callback 时，Pi worker 的外层超时负责终止无法退出的线程。

## 运行时数据与生命周期

- Linux：`$XDG_RUNTIME_DIR/pi-nvim/<instance-id>.json`。
- macOS：`$TMPDIR/pi-nvim/<instance-id>.json`。
- 登记文件包含 `instance_id`、`pid`、`started_at`、`socket`、`rex_block`、`paired_rex_block`。worker 只读取配对目标的文件。
- Pi UI 管理配对和模型状态。每个 `execute` 请求的 `neovim` 字段携带 `instance_id` 和 `pairing_id`，未配对时为 `null`。
- worker 用 Pi 会话 ID、会话工作目录、worker PID 和 `pairing_id` 发起 RPC 握手。Neovim 校验实例和配对身份。
- Python 正常退出时通过 `atexit` 断开 agent 连接。worker 重置后，只要配对仍有效，新 worker 就能通过 `nvim.current()` 重新连接。Neovim 重启会生成新实例 ID。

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
