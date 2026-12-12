---
name: nvim-use
description: 连接与 Pi 配对的 Neovim，读取当前窗口和未保存的 buffer、调用 LSP、操作编辑器。用于现场排查和源码导航。
---

# Neovim Use

在需要操作 Neovim 的 `python_repl` cell 开始时调用 `nvim.current()`。它按需连接当前配对的实例，同一配对下会复用活连接：

```python
import nvim_use as nvim

editor = nvim.current()
```

Pi 会话与 Neovim 实例一对一配对。同一 Rex tab 的同一主机上只有一个 Pi 和一个可用 Neovim 时，Pi 自动配对。如果没有配对或需要切换实例，请用户在 Pi 执行 `/nvim` 选择实例，再在新 cell 中调用 `nvim.current()`。用户可在 Neovim 用 `:PiConnection` 查看状态，用 `:PiDisconnect` 解除整个配对。

## 原生编辑器 API

`editor.run(callback)` 向同步 callback 提供原生 `pynvim.Nvim`。所有原生对象操作都在 callback 内完成；可以保留对象供同一连接的后续 callback 使用。返回需要打印的数据，再在 cell 主线程展示。

```python
def inspect(nv):
    return {
        "tabs": [tab.handle for tab in nv.tabpages],
        "windows": [
            {"id": win.handle, "buffer": win.buffer.handle, "cursor": win.cursor}
            for win in nv.windows
        ],
        "buffers": [{"id": buf.handle, "name": buf.name} for buf in nv.buffers],
        "current": {
            "tab": nv.current.tabpage.handle,
            "window": nv.current.window.handle,
            "buffer": nv.current.buffer.handle,
        },
    }


print(editor.run(inspect))
```

`nv.current.buffer` 是当前窗口显示的 buffer。buffer 可以出现在多个窗口；光标属于 window。原生 `window.cursor` 是 `(1-based row, 0-based UTF-8 byte column)`。原生 buffer 切片按 0-based 行号、右端不包含。

```python
text = editor.run(lambda nv: nv.buffers[buffer_id][10:30])
value = editor.lua("return vim.fn.getcwd()")
editor.command("copen")
```

读取与查询时保留用户的焦点、窗口和未保存修改。移动、修改、保存使用明确的原生操作。编辑已经打开的文件前读取 buffer，避免拿磁盘旧内容覆盖未保存编辑。

## LSP：按 URI 自行探索

先检查 client 的 workspace、能力和 `offset_encoding`，选择覆盖目标文件的 client。原生请求无需 buffer；参数和结果沿用该 client 的 LSP 编码。

```python
print(editor.lsp.clients())

result = editor.lsp.request(
    client_id=client_id,
    method="textDocument/definition",
    params={
        "textDocument": {"uri": "file:///project/src/config.rs"},
        "position": {"line": 41, "character": 8},
    },
)
print(result)
```

LSP 的 `line` 和 `character` 都从 0 开始。`character` 的单位按 client 的 `offset_encoding`，通常为 UTF-16。构造本机文件 URI 可用 `Path(path).resolve().as_uri()`。

`request()` 支持全部标准方法和 server 扩展，例如 references、hover、symbols、completion/resolve、rename、codeAction/resolve、formatting、callHierarchy、typeHierarchy。方法参数按 LSP 规范填写；请求结果由调用者决定如何展示或应用。

如果 server 要求文档已同步，显式加载到后台 buffer 并附着指定 client：

```python
buffer_id = editor.lsp.open_document(client_id=client_id, uri=uri)
```

已有 buffer 的未保存内容会保留；用户窗口和焦点保持不变。后续文本变更、保存和卸载用 Neovim 原生 API，由 Neovim 管理文档版本与同步。

## LSP：使用编辑现场

```python
buffer_id, cursor = editor.run(
    lambda nv: (nv.current.buffer.handle, nv.current.window.cursor)
)

result = editor.lsp.request(
    method="textDocument/references",
    buffer=buffer_id,
    editor_position=cursor,
    params={"context": {"includeDeclaration": True}},
)
```

`buffer + editor_position` 自动生成 URI、转换坐标。只有一个附着 client 支持方法时自动选它；多个候选时显式传 `client_id`。`params` 可补充方法参数，例如 `context`、`newName`。也可用 `editor.lsp.position_params(...)` 单独获取 `{client_id, params}`。

诊断来自 Neovim 当前缓存：

```python
print(editor.lua("return vim.diagnostic.get(...) ", buffer_id))
```

## 生命周期与执行

- `run()`、`lua()`、`command()` 默认 30 秒，`nvim.current()` 建连默认 10 秒。时间单位均为秒。
- LSP `request()` / `execute_command()` 默认 30 秒；超时或 Python 中断会取消请求，连接保留。
- 原生 callback 超时或中断会关闭连接，阻止后续排队 callback。已经执行的修改保留。
- 解除或更换配对、Neovim 退出、worker 重置或连接关闭后，旧 handle 失效。重新调用 `nvim.current()`，再获取 buffer、窗口和 LSP client 信息。即使用户重新配对同一实例，也要重新获取。
- `editor.disconnect()` 只关闭 worker 的 agent 连接，保留 Pi 配对。之后可调用 `nvim.current()` 重新连接。
- 在 callback 内只用原生 `nv`，外层 `editor` / `editor.lsp` 在 cell 主线程调用。

更多原生编辑、事件订阅、rename、code action 示例见 [操作示例]。包接口与日志位置见 [README]。

[操作示例]: references/operations.md
[README]: ../../README.md
