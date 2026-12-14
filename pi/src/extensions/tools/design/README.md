# Pi Design

浏览器设计工作区与当前 Pi TUI 会话共用一个作品。手动编辑、调参和评论
自动保存。作品是普通 React/Vite 项目，源码和设计 JSON 都支持直接文件编辑。

## 使用

`/design` 打开管理面板。项目连接后，可在空编辑框按 `↓` 选中 footer
里的 **Design**，再按 `Enter` 打开同一面板。面板可打开当前工作区、切换项目，
或选择 **Disconnect** 解除会话连接并停止预览。选择 **New project** 后输入需求，
模型按 design skill 创建项目并调用 Python SDK 注册、打开。

连接、设计数据或画布选区发生变化后，下一条进入模型对话的用户消息会附上设计上下文。
断开后可以从项目清单重新连接。

```python
import pi_design

project = pi_design.current()
state = project.read_state()
```

项目清单在 `~/.pi/agent/design/projects.json`。每个 Pi 会话的本地服务
负责自己的活动项目和预览进程；退出或 reload 时关闭。项目源码、参数和评论
保留在项目目录，下一次选择项目后继续。

### 从 Rex 打开远端项目

在 Mac 的 Rex **Settings → General → Client Info** 开启 **Remote Control**，
然后在远端 Pi 用 `/design` 打开作品。`rex open` 在客户端浏览器打开工作区。
编辑器、画板和热更新共用一个转发端口，作品保留原来的 Vite 路由。

每个 Pi 会话占用一个独立端口。工作区地址里的 `/__pi_design/<实例 ID>` 随服务
启动生成；重启后用 `/design` 重新打开。直接访问同一端口的 `/` 可以单看作品。
多个会话打开同一目录时，源码、参数和评论会相互同步；需要独立修改时用不同目录。

### 预览与重播

选中画板，点右上角 **Preview** 或按 `P`。没有选区时打开项目中的第一块画板。
预览按画板的尺寸和起始路由重新加载作品，可以操作按钮、输入和滚动页面。
点 **Replay** 或在输入框外按 `P` 会从头加载，页面入场动画重新播放。
和刷新网页一样，作品自行写入浏览器存储的数据会保留。

顶部可切换画板或在新标签页打开作品。点 **Exit preview** 或按 `Esc` 返回原来的
编辑视图。原型中的对话框可以先使用 `Esc` 关闭自己。

### 导航和编辑

| 操作         | 方法                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------- |
| 平移画布     | 双指滑动或滚动鼠标滚轮；按住空格拖动，或用 `H` 切到手形工具                               |
| 缩放画布     | 在指针位置捏合或按住 `Ctrl` 滚动；点右下角百分比可选择 100% 和 Fit selection              |
| 聚焦画板     | 双击画板标题或左侧名称。按 `1` 查看全部画板                                               |
| 调整侧栏     | 拖动分隔线改变宽度，双击恢复默认宽度。顶部按钮可单独开关侧栏，画布上按 `Tab` 同时开关两侧 |
| 管理画板     | 左侧 **Artboards** 可独立展开多个画板。用行末菜单重命名或复制；顶部可按名称或位置排序     |
| 调整项目参数 | 在 **Tune** 中调整。拖动滑块实时保存，松手后只生成一条历史；拖回起始值不新增快照          |
| 编辑元素     | 按 `V` 后选中元素，在 **Design** 中查看样式、修改或重置覆盖值。同 ID 元素共享修改         |
| 编辑文字     | 双击可编辑文字。`Enter` 或失焦提交，`Shift+Enter` 换行，`Esc` 放弃这次输入                |
| 添加评论     | 按 `C` 后点击画板，输入意见，按 `⌘Enter` / `Ctrl+Enter` 提交。切换右侧标签保留本页草稿    |

左下角 **Design history** 记录本次打开期间的参数、文字、样式、画板和评论，不包含
React 源码。切换作品或重启服务后重新记录。视口和画板列表排序按项目保存在当前
工作区地址的浏览器本地存储中。编辑器配色保存在 `~/.pi/agent/design/preferences.json`。

已有作品如果仍在使用旧版运行时，先断开预览，在作品目录执行
`pnpm install --frozen-lockfile` 刷新 `file:` 依赖，清除 `node_modules/.vite` 下的
预构建缓存，再用 `/design` 打开。新版画板共享编辑器的连接。

## 结构

| 目录或文件                 | 职责                                  |
| -------------------------- | ------------------------------------- |
| `index.ts`、`selector.ts`  | `/design`、会话关联、TUI 输入上下文   |
| `service.ts`               | 本地服务进程的启动和关闭              |
| `native/`                  | Rust 状态服务与 PyO3 Python SDK       |
| `web/`                     | React 画布、属性面板、参数与评论      |
| `react/`                   | 作品中的可编辑 React 组件和浏览器通信 |
| `skills/design/`           | 模型的创建、修改和验证流程            |
| [protocol.md](protocol.md) | 项目文件、HTTP 与浏览器消息格式       |

普通第三方依赖安装在作品自己的 `package.json` 中。编辑器全局安装，
作品只依赖小型 `@pi-design/react` 运行时。

## 构建与安装

从仓库根目录执行：

```sh
pnpm --dir pi install
pnpm --dir pi run build
uv sync --project pi/src/extensions/tools/python --locked
uv run --project pi/src/extensions/tools/python --no-sync python pi/src/extensions/tools/python/environment_manifest.py
pnpm --dir pi run typecheck
```

正式分发使用 `./dots.sh sync`：安装 Python 原生包、构建 Web 与运行时、
写环境清单并链接扩展。之后在 Pi 中 `/reload`。

运行时包的构建产物在 `react/dist/`，Web 产物在 `web/dist/`，均不入库。
服务日志在 `~/.pi/agent/design/logs/<session-id>.log`。
