---
name: computer-use
description: 在 macOS 上用 python_repl 操作原生 App 和 Electron 桌面窗口，读取 Accessibility 树、编辑选区、执行菜单、设置滑块、等待焦点变化、截图、投递前后台键鼠事件或使用虚拟屏。Chromium 网页用 browser-use，Kitty 终端用 terminal-use，Neovim 用 nvim-use。
---

# macOS Computer Use

在 `python_repl` 主线程执行。每个登录用户同时只允许一个控制会话，可跨 cell 复用。先查看目标和能力：

```python
import computer_use as cu

desktop = cu.connect()
print(desktop.capabilities())
print(desktop.displays())
print([(w.pid, w.id, w.app.name, w.title, w.bounds) for w in desktop.windows()])
```

按实际读到的 PID、窗口 ID 选择唯一窗口，不凭标题或位置猜测。按需执行：

```python
(w,) = [w for w in desktop.windows(pid=pid) if w.id == window_id]
print(desktop.capabilities(w))
shot = w.capture()
display_image(shot.png)
print(w.ax.tree(depth=3, limit=40))
```

缺少控制或录屏权限时，让用户在运行 Pi 的 Mac 上打开 `~/Applications/PiPython Setup.app`。授权后若旧进程仍显示缺权限，重启 Python 会话再检查。不要替用户操作授权界面。

## 选择操作路径

| 用户需要的行为 | AX 语义操作       | 键鼠事件             |
| -------------- | ----------------- | -------------------- |
| 不激活后台应用 | `w.background.ax` | `w.background.input` |
| 显式接管前台   | `control.ax`      | `control.input`      |

后台操作要求目标进程处于后台，可能改变应用内部焦点。操作前检查窗口和控件。不要自动把后台操作升级为前台接管，或在 AX 和键鼠之间自动切换。

- 编辑文字时，先用 `field = w.ax.focused()` 确认接收控件。全选用 `w.background.ax.select_all(field)`；局部选择用 `select(field, start, end)`，索引同 Python 字符串切片。替换用 `replace_selection(field, text, expected=old_text)`，空选区可插入。后台 `⌘A` 可能无效。
- 查菜单用 `w.app.menu.find(shortcut="cmd+s")` 或 `find(path=("文件", "存储"))`。核对唯一路径、启用状态和目标窗口后，调用 `w.background.menu.invoke(item)`；再检查文件或界面变化。菜单命令可能影响整个应用。
- 滑块、步进器用 `w.background.ax.set_number(element, value)` 并查看 `observed`。画布、拖动或需要真实按键时用 `input`。macOS 15.3.1 的后台滑块可能只处理按下点。
- Electron 仅有窗口外壳时，显式调用 `w.background.ax.enable_electron()`，再读目标窗口的 AX 树。应用可能延迟提供内容，超时后只重新观察。

```python
(button,) = w.ax.find(role="AXButton", title=button_title)
print(button.actions())
receipt = w.background.ax.perform(button, "AXPress")
print(receipt)
```

坐标默认是窗口左上角起算的逻辑点。按截图选择坐标时用 `relative_to=shot`，单位为这张图的像素。窗口移动、缩放或显示器布局变化后重截。台前调度缩略图与真实窗口范围不一致时，先检查窗口状态。需要切换控件时先显式点击或用 AX 聚焦，再读回。

```python
w.background.input.click(x, y, relative_to=shot)
print(w.ax.focused())
```

### 让收进台前调度的窗口在后台保持展开

如果用户同意短暂切换前台，可显式调用 `desktop.prepare_background(w)`。让用户停留在另一个应用的工作窗口。面板会同时说明目标应用和要切回的应用，确认一次即可。调用返回时已结束接管，可以跨 cell 使用 `w.background`。

```python
display = desktop.prepare_background(w)
print(w.refresh().bounds, w.capture().size)
```

任务结束调用 `display.close()` 回迁。用户只允许后台操作时，不要调用这个入口。普通后台窗口已经能完整截图时可直接操作，无需切换前台。窗口位置或焦点改变导致准备失败时，先核对现场，不自动再次申请。

如果目标由 yabai 平铺，且用户同意临时浮动，使用 `desktop.prepare_background(w, yabai_float=True)`。已有虚拟屏且窗口已展开时，也可以直接 `display.place(w, yabai_float=True)`。其余平铺窗口会重新布局，恢复平铺后顺序和比例可能改变。

### 持续接管前台

每块屏幕上方居中显示接管请求。用户点击「允许」后，目标窗口会激活，`with` 作用域内共享一次接管。用户可随时在顶部悬浮条点击「断开」结束控制会话；断开后不自动重连。

```python
with desktop.foreground(w) as control:
    control.ax.perform(button, "AXPress")
```

## 判断动作是否生效

查看返回的 `Receipt`。异常看 `exc.receipt` 或 traceback 附注；`desktop.last_receipt` 保留最近一次动作的回执。

- `verified`：已读回请求的选区、文本、数值或 Electron 内容树。保存到磁盘等后续效果另行确认。
- `pre_dispatch_refusal`：本次动作没有投递，先解决拒绝原因。
- `dispatched_unverified` 或 `indeterminate`：先看 `steps`、`pending`、`events`，再读 AX 属性或截新图。**不要直接重放**，尤其是菜单、长文本和部分完成的拖动。可用 `w.ax.wait_focus(previous)` 等待焦点变化；需要通知时在动作前用 `with w.ax.watch(...)` 订阅。

会话关闭前释放按键，任务结束调用 `desktop.close()`。cell 失败或中断会关闭会话；旧句柄失效。重新连接后先核对实际状态。

启动应用、虚拟屏、裁剪换算、原始属性、组合键、拖动和异常处理见 [API 参考]。

[API 参考]: references/api.md
