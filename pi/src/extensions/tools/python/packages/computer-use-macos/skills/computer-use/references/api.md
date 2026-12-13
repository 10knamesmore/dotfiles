# macOS 桌面 API

## 会话、应用与窗口

- `desktop = cu.connect()` 获取独占会话，支持 `with`。`desktop.status` 为 `active`、`revoked` 或 `closed`。`close()` 可重复调用；回迁或输入清理失败会抛出 `ExceptionGroup`。
- `desktop.capabilities(target=None)` 返回 `ax`、`post`、`screen`、`window_stamp`、`virtual_display`。指定窗口或应用会增加 `target_ax`，失败时附原因。系统预检和单个应用的实际行为可能不同。
- `desktop.apps()` 的应用快照字段为 `pid`、`started`、`bundle_id`、`bundle_path`、`name`、`frontmost`。`desktop.launch(path_or_bundle)` 请求后台启动，返回应用，`reused` 表示是否复用实例。目标仍可能自行激活。
- `desktop.windows(pid=None, include_offscreen=False, all_layers=False)` 默认按前到后返回屏上普通窗口。`app.windows()` 仅列该应用。`w.refresh()` 返回包含最新 `bounds`、`title`、`onscreen` 的快照。`bounds` 为全局 `(x, y, width, height)`，单位为逻辑点，允许负原点。
- `w.move(x, y)`、`w.resize(width, height)`、`w.minimize()`、`w.restore()` 通过 AX 修改并返回新快照。应用可能限制窗口尺寸或不支持某个属性。

## 截图

`w.capture()` 截单个窗口，即使被遮挡也能单独观察。`display.capture()` 截显示器，`app.capture(display)` 只包括该进程在此显示器上的窗口。`desktop.displays()` 列出 `id`、`bounds`、`scale`、`main`。

```python
shot = w.capture()
print(shot.size, shot.bounds)
small = shot.crop((0, 0, *shot.size), size=(640, 400))
display_image(small.png)
```

按缩图读出的像素坐标传 `relative_to=small`。`crop` 的矩形为 `(left, top, right, bottom)`，右边和下边不包含在结果里。点击优先使用单窗截图，菜单、弹窗和子窗口可能需要单独选择。截图无法判断控件内容在之后是否改变。

## Accessibility

`w.ax` 查询窗口子树，`app.ax` 查询应用和菜单。`root` 为根元素，`focused()` 返回当前控件或 `None`。`tree(depth=8, limit=300, timeout=3)` 返回带深度、角色、标题、描述及元素引用的行；`find(role=..., title=..., description=...)` 在相同预算内精确匹配并返回列表。`w.ax.element_at(x, y, relative_to=shot)` 按窗口子树的几何范围选择最深匹配项。

元素支持 `attributes()`、`get("AXTitle")`、`value()`、`children()`、`actions()`、`writable("AXValue")`。用 `element.same(other)` 比较同一应用的 AX 引用。不支持的属性可能抛出 `NotImplementedError`。

```python
(field,) = w.ax.find(role="AXTextField")
if field.writable("AXValue"):
    w.background.ax.set(field, "AXValue", text)
    print(field.value())
```

`.ax.perform(element, action)` 和 `.ax.set(element, name, value)` 均要求元素属于所选窗口。`AXRaise` 需要前台作用域。保护输入框不可读取明文或直接写入。

### 文本与选区

以下用 `target = w.background`，也可使用前台接管作用域内的 `control`。文本控件须有可读的完整字符串、单一选区，且确实是目标窗口的焦点。操作会再次核对焦点和原内容。以 `A😀中B` 为例：

```python
target = w.background
field = w.ax.focused()
print(target.ax.select(field, 1, 2).observed)  # (1, 2)，选中 😀
print(target.ax.replace_selection(field, "海🌊", expected="😀"))
print(field.value())  # A海🌊中B
```

`select(field, start, end)` 使用非负 Python 字符串索引，左闭右开；相等时移动插入点。`select_all(field)` 选择完整内容。`replace_selection(field, text, expected=None)` 可用 `expected` 检查选中文字；传 `text=""` 删除选区。选区为空时写入会插入文本。操作读回全文和选区，`observed` 为 AX 原生 `(起点, 长度)`，单位为 UTF‑16 码元。回执不保存文本。替换后光标位置由应用决定。

### 菜单

`app.menu.items(depth=8, limit=2000, timeout=5)` 返回有标题的 `MenuItem` 快照。`app.menu.find(name=None, path=None, shortcut=None, ...)` 可组合精确标题、完整路径和快捷键过滤，返回所有匹配项。`path` 可用元组或 `"文件 > 存储"`，`shortcut` 可用 `"cmd+s"`、`"⌘S"` 或 `("cmd", "s")`。深度按标题计，节点上限含容器和分隔符；不主动展开菜单，动态项可能缺失。

```python
matches = w.app.menu.find(shortcut="cmd+s")
print([(i.path, i.enabled, i.mark) for i in matches])
```

核实命令目的、路径和作用范围后再执行 `target.menu.invoke(item)`。只接受同一应用实例中仍存在、明确启用且支持 `AXPress` 的叶子项；应用内焦点窗口必须匹配，已知主窗口冲突时也会拒绝。`MenuItem` 另有 `name`、`role`、`shortcut`、`identifier`、`has_submenu`。禁用状态可能要在应用刷新菜单后才改变。执行不会发送快捷键。应用级命令可能打开窗口、改变焦点或影响其他文档。

### 数值控件

`target.ax.set_number(element, value, tolerance=0, max_steps=100, method="auto")` 支持 `AXSlider`、`AXIncrementor` 和 `AXScrollBar`。`auto` 对可写的 `AXValue` 发送数值，其余使用 `AXIncrement` 或 `AXDecrement`。`write`、`step` 可明确限定方式。写入后读回不符就停止，绝不补发另一种操作。

`tolerance` 为绝对误差，默认要求精确相等。步进上限为 1–500。每步读回结果；数值不动、方向错误、目标落在步距之间或用完预算时停止并报错。`observed` 为最后读到的值，已执行的步进不会回滚。

### 通知与焦点

先注册，再执行动作。`app.ax.watch(...)` 默认监听应用，`w.ax.watch(...)` 默认监听窗口，也可传同一棵树的 `element=`。同名未读通知会合并。`supported` 是注册成功的名称；`wait(timeout=3)` 返回一个通知名，超时返回 `None`，`wait(0)` 非阻塞。退出 `with`、显式 `close()` 或关闭桌面会话都会注销。

```python
with w.ax.watch("AXValueChanged", element=slider) as changes:
    receipt = target.ax.set_number(slider, 42)
    print(changes.supported, changes.wait(0.3), receipt.observed)
```

`w.ax.observe(element, name, timeout=3, interval=0.1)` 从调用时读到的标量或单个 AX 引用开始等待，返回变化后的值。`previous = w.ax.focused()` 后可在动作后用 `w.ax.wait_focus(previous, timeout=3)` 检查焦点，包括返回 `None`。两者超时抛出 `TimeoutError`，时间单位为秒。支持通知时也定时复查；无对应通知时按 `interval` 轮询。通知只能提示重新读取，不能证明某个动作成功。

### Electron

`target.ax.enable_electron(timeout=4)` 仅适用于包含 `Electron Framework.framework` 的桌面应用。先查窗口树，若没有带子节点的 `AXWebArea`，向应用根写一次 `AXManualAccessibility=True` 并等待读回。该设置的范围是整个进程。超时后用 `w.ax.find(role="AXWebArea", depth=16)` 和 `children()` 重新观察，避免重复写入。SDK 不重启应用，也不添加启动参数。

## 动作回执

前后台 `target.ax`、`target.menu.invoke` 和 `target.input` 的操作返回 `Receipt`；`hold` 是上下文管理器，按键的按下与释放分别记账。窗口移动、启动和截图仍返回对应对象。异常通过 `exc.receipt` 和 traceback 附注报告；`desktop.last_receipt` 仅保存最近一次，关闭后仍可查看。

| `status`                | 证据与处理                                                             |
| ----------------------- | ---------------------------------------------------------------------- |
| `pre_dispatch_refusal`  | 本次操作未投递。修正前提后再决定是否执行。只有此状态 `retry_safe=True` |
| `dispatched_unverified` | 原始 AX、菜单或键鼠调用完成。检查应用实际变化                          |
| `indeterminate`         | 发送或验证期间失败，可能已有部分或完整效果。先观察，避免重放           |
| `verified`              | 已读回本方法的目标状态。目标原本就满足时，`steps` 为空                 |

`operation`、`pid`、`window_id`、`foreground` 标识操作和路径。`steps` 是按顺序记录的 `(步骤名, 连续完成次数)`；`pending` 是未能确认返回的步骤。`events` 统计这次调用期间此路由实际发出的 Quartz 事件，含释放，AX 操作为零。`type_text` 的一步是一个字素，通常对应一对按下与释放。已投递字素数不保证等于应用插入的字符数。`observed` 记录读回的选区或数值。

## 键鼠

`w.background.input` 与 `with desktop.foreground(w, timeout=45) as control` 中的 `control.input` 使用以下方法。前台接管会改变系统焦点和指针位置，面板确认超时单位为秒。

| 方法                                                        | 约定                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------- |
| `move(x, y)`、`click(x, y, button="left", count=1)`         | `left`、`right`、`middle`，支持单、双、三击                           |
| `button_down(x, y)`、`button_up(x, y)`                      | 可指定 `button`。成对使用，避免在两个 cell 之间保持按下               |
| `drag((x1, y1), (x2, y2), steps=12, duration=0.3)`          | 窗口内左键拖动。检查控件终值                                          |
| `scroll(x, y, dy=..., dx=0)`                                | Quartz 像素滚动量，正数向上或向左                                     |
| `press("a", modifiers=["cmd"])`                             | ANSI 键位名或虚拟键码 0–127；修饰键 `cmd`、`shift`、`option`、`ctrl`  |
| `key_down(key)`、`key_up(key)`、`with input.hold("shift"):` | `hold` 只释放本层取得的键。`release()` 释放当前目标持有的全部键和按钮 |
| `type_text(text)`                                           | 按 Unicode 字素发送，不改剪贴板。单个字素最长 20 个 UTF-16 单元       |

所有指针方法均接受 `relative_to=shot`。当可读取的 AX 窗口范围与 Quartz 范围不一致时，指针操作和虚拟屏迁移会被拒绝，常见于台前调度缩略图或窗口动画。连续持有输入 60 秒会触发释放并撤销路由。键盘事件要求目标应用内部焦点窗口和焦点控件都属于目标窗口。应用菜单快捷键、Hover、拖动效果依赖具体控件，不能仅凭调用成功判定。macOS 15.3.1 上后台拖动滑块的终值不可靠，两机演示应用中的后台 `⌘A` 均未产生全选效果。

## 虚拟显示器

### 一次确认后切回工作窗口

`desktop.prepare_background(w, size=(1440, 1080), timeout=45, yabai_float=False)` 为目标窗口新建虚拟屏，返回 `VirtualDisplay`。适合台前调度把窗口收成缩略图、需要先展开再持续后台操作的场景。`timeout` 是等待用户确认的秒数，给 REPL cell 留出额外的屏幕创建、切换和回迁时间。

1. 保持另一个应用的工作窗口在前台。目标窗口要能移动，不能最小化或全屏。会话中不能已有虚拟屏、前台接管或按住的输入。
2. SDK 记录原工作窗口，先创建虚拟屏，再显示一次确认。允许后，短暂激活目标窗口，等待 Quartz 和 AX 的位置、大小稳定一致，必要时缩小窗口，再将它移到虚拟屏。
3. SDK 切回原工作窗口，关闭接管面板并核实目标仍在虚拟屏上。返回后通过原窗口句柄继续操作。`w` 的快照属性仍是旧值，使用 `w.refresh()` 重新读取。

```python
with desktop.prepare_background(w) as display:
    print(display.bounds, w.refresh().bounds)
    print(w.capture().size)
    # 此处可使用 w.background.ax、w.background.menu、w.background.input。
```

跨 cell 时用 `display = desktop.prepare_background(w)` 保留显示器，结束时调用 `display.close()`。拒绝、确认超时或准备失败会释放新建的虚拟屏。用户切走焦点时不会主动抢回；断开接管会撤销会话。失败时应用可能已经激活，先检查实际焦点和窗口位置。回迁恢复的是展开后的几何范围，不保证重新收进台前调度侧栏。

### 直接迁移已展开的窗口

```python
with desktop.virtual_display(size=(1280, 800)) as display:
    moved = display.place(w)
    print(moved.bounds)
    display_image(moved.capture().png)
print(w.refresh().bounds)
```

每个会话同时一块 1× 虚拟显示器。`display.launch(path_or_bundle)` 只迁入能够唯一确定的新窗口；复用原窗口时，先查找再显式 `place`。关闭时尝试恢复仍在托管位置的窗口，再移除屏幕。用户或应用改变窗口范围后，SDK 放弃自动回迁。进程被强杀时无法保证精确复位。

虚拟屏与物理屏共享登录会话、应用、键盘焦点和指针。虚拟屏上的前台操作同样需要确认，可能让指针离开物理屏。跨进程文件拖放、登录窗口操作和自动解锁不在接口范围内。

### yabai 平铺窗口

`desktop.prepare_background(w, yabai_float=True)` 和 `display.place(w, yabai_float=True)` 可临时将目标窗口从 `bsp` 或 `stack` 布局中移出。默认不调用 yabai。启用时需要 `PATH` 中的 `yabai` 和运行中的服务。SDK 核对窗口 ID、PID 和当前浮动状态，切换后再读回。原本已浮动的窗口保持浮动。

浮动时同一空间的其他窗口可能改变大小。关闭显示器时，SDK 先回迁窗口，再恢复自己解除的平铺；布局顺序和比例由 yabai 决定。手动移走或调整窗口后，SDK 会放弃自动回迁及平铺恢复。若 worker 被强杀或 yabai 服务退出，检查窗口的实际位置和浮动状态，避免盲目重复切换。
