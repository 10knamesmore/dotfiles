# macOS Computer Use

`python_repl` 在 macOS 的图形会话中通过 LaunchServices 启动 `PiPython.app`，加载项目 `.venv` 内的 `computer_use`。Python 和 Rust 扩展在同一进程中完成截图、Accessibility（AX）和键鼠操作。虚拟显示器与物理屏共享用户、应用、焦点和输入设备。

## 安装与授权

1. 在 dotfiles 根目录运行 `./dots.sh sync`。这会准备 uv 环境、安装两个 App 并构建接管面板。新安装后重新加载 Pi，确保使用新的 Python worker。
2. 从 Spotlight 或 Finder 打开 `~/Applications/PiPython Setup.app`。分别设置控制电脑和屏幕录制。**授权对象是 `PiPython.app`**。系统要求手动添加时，可把向导里的图标拖到文件选择器，或复制完整路径，在「+」弹出的窗口中按 `⌘⇧G` 粘贴。
3. 返回向导查看结果。已打开的 worker 如果仍缺权限，关闭该会话后重新启动。没有图形访问权限的登录会话可继续使用普通 Python，无法连接桌面。

系统授权适用于这个解释器加载的所有 Python 代码和依赖，只在可信环境使用。SDK 的前台确认无法限制同一进程内直接调用系统 API 的代码。`PiPython Setup` 和接管面板不需要控制或录屏权限。

在 `python_repl` 中确认可用能力：

```python
import computer_use as cu

with cu.connect() as desktop:
    print(desktop.capabilities())
    print(desktop.displays())
```

操作流程见 [Computer Use skill]。编辑选区、按快捷键查找菜单、精确设置滑块、订阅通知和检查动作回执见 [API 参考]。

## 确认操作结果

`w.background` 和 `desktop.foreground(w)` 提供相同的 `ax`、`menu` 和 `input` 接口。后台操作不会自动转到前台。要全选文本，先确认 `field = w.ax.focused()` 是目标，再执行 `w.background.ax.select_all(field)`。要模拟按键，直接使用 `w.background.input.press("a", modifiers=["cmd"])`。

文本编辑和数值设置会读回结果；原始 AX 调用、菜单和键鼠只确认投递。处理异常时检查 `exc.receipt` 或 traceback 附注。若回执为 `indeterminate`，先核对当前状态，避免重复写入。订阅 `AXObserver` 时用 `with w.ax.watch(...)`，并在动作前进入作用域。

## 台前调度下的后台操作

窗口被收进侧栏时，`display = desktop.prepare_background(w)` 会先创建虚拟屏，再请求一次短暂接管。确认后展开并迁移目标窗口，切回原工作窗口，结束接管。随后可以跨 cell 使用 `w.background`，任务结束时 `display.close()` 回迁。原工作窗口和目标窗口需要分属不同的应用。普通后台操作不会触发这个流程。

使用 yabai 平铺时，可显式传 `yabai_float=True` 临时浮动目标窗口。`display.place(w)` 也支持该选项。回迁后会尝试恢复平铺，其他窗口的布局可能变化。默认不调用 yabai。

## 维护

- [安装器] 根据实际解释器和动态库的摘要决定是否重建。ad-hoc 签名绑定 CDHash，替换解释器甚至仅修改 `Info.plist` 都可能需要重新授权。脚本、Rust 扩展和 UI 留在签名包外。
- [启动器] 在私有临时目录通过 Unix socket 一次移交文件描述符，随后 Node 与 worker 直接通信。它监控 Pi、uv 和实际 worker 的退出。`open` 的退出码不能说明 cell 是否成功。
- [控制线程] 在用户断开或面板退出时阻止后续前台投递，并尝试逆序释放已按下的键和按钮。连续持有输入 60 秒会撤销该路由。Python 抛错或被中断时会关闭桌面会话；`SIGKILL` 时无法保证按键释放和窗口精确回迁。
- 从 `pi/src/extensions/tools/python/` 运行 `.venv/bin/python macos/permissions.py --check` 可查看实际 App 路径、签名摘要及三项权限。直接在终端调用 Python 查询，结果可能属于终端。

## 已知边界

- macOS 27.3 与 15.3.1 均已实测 TextEdit 后台选区与替换、AppKit 菜单执行、滑块写值、步进器、焦点通知、虚拟屏迁移和回迁。后台应用可能返回禁用的菜单项，SDK 会拒绝调用。`⌘A` 不保证全选；15.3.1 的后台滑块有时在第一条拖动事件到达前就结束跟踪。
- 台前调度可能只提供缩略图，位于显示器范围外时单窗截图可能失败。AX 仍可能读到原始窗口。窗口范围冲突时，不用缩略图作点击坐标。
- `enable_electron()` 按 [Electron 官方说明] 请求辅助功能，只有目标窗口暴露非空内容树才报告成功。MacBook 上独立 VS Code 1.109.5 实例在后台可能超时；不保证所有 Electron 版本都能即时提供内容。Chromium 网页交给 `browser-use`。
- 跨 Space 和其他 UI 框架需按应用验证。私有窗口路由符号或虚拟显示器类不可用时，对应操作会报错。

[Computer Use skill]: skills/computer-use/SKILL.md
[API 参考]: skills/computer-use/references/api.md
[安装器]: ../../macos/install.py#L113
[启动器]: ../../macos/launcher.py#L148
[控制线程]: src/control.rs
[Electron 官方说明]: https://www.electronjs.org/docs/latest/tutorial/accessibility#macos
