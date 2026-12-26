# 在本机协作的 Pi 会话

在已打开的 Pi 窗口执行 `/reload`。使用同一个 Pi agent 目录的会话可以跨项目联系。每个会话都有一个原生 Session ID；关闭窗口再恢复会话仍沿用原 ID。`/fork` 和 `/clone` 会生成新 ID。

## 选择协作方式

| 需要                     | 让 Pi 做什么                            | 如何收尾                                                      |
| ------------------------ | --------------------------------------- | ------------------------------------------------------------- |
| 持续协作，随时人工接手   | 创建 Peer，Rex 会在后台打开一个独立窗口 | 双方主动发私信；关闭任一 Peer 不影响另一个                    |
| 委托一次调查、实现或审查 | 创建 Subagent，后台运行 `pi --mode rpc` | 自动返回最后一条回复、执行状态和用量，随后离线                |
| 让后一步使用前一步的结果 | 按 [Workflow 脚本指南] 编排 Subagent    | 中间结果返回脚本，最终结果交给发起方。用 `/agents` 查看和停止 |

你直接打开的 Pi 和新建的 Peer 权限相同。每个 Peer 都可以创建其他 Peer、Subagent 和 Workflow。退出、切换或重载发起方会停止它正在运行的 Subagent 和 Workflow，其他 Peer 继续运行。

例如，运行 `pi --group editor`，再告诉 Pi「开一个名叫界面审查的 Peer 检查交互，发现问题直接和我讨论；另派一个 Subagent 核对快捷键，结束后汇报」。新 Peer 默认继承 Group，也可在创建时另选。Peer 把分工、约定和交接写进 `~/.pi/agent/groups/editor/` 下的 Markdown 文件。目录会保留，不会自动广播改动。Group 用于发现和共享资料，不限制文件访问。

## 委托一次性任务

在初始说明里写清要查什么、需要哪些资料、期望返回什么。Subagent 继承委托方的 Group，方便事后按组查找，但没有 Profile，系统提示也不包含共享目录路径。需要参考团队约定时，在任务中给出文件路径。运行期间 Peer 可以发补充指令。Subagent 无法主动发私信、向用户提问或继续委托；遇到需要人决定的事项，它会在最终回复里说明。

后台 Subagent 使用[独立的扩展清单][后台扩展]，保留 `read`、`bash`、`apply_patch`、`python_repl`、`websearch`、`webfetch`，以及会话历史、活动观测和消息接收。`bash` 没有交互式 `sudo` 选项。项目指令、常规 Skill 和 Python SDK 仍可用。后台不会自动加载清单外的全局或项目扩展、主题和提示模板。需要 Visualize、Mermaid、设计画布、人工审批或项目专属扩展时，使用 Peer。

## Peer 的协作工具

| 工具            | 参数和结果                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_spawn` | `kind` 取 `peer` 或 `subagent`，必填 `prompt`、`model`（`mid`、`high`、`max`）。可选 `label`、`cwd`、`thinkingLevel`、`fork`。只有创建 Peer 时可以指定 `group`。返回新 `sessionId`           |
| `sessions`      | `action: "list"` 可用 `group` 精确筛选。Peer 还可用 `wait`、`stop`、`close` 和完整 `sessionId` 管理自己的 Subagent。等待会被新消息打断。一次性会话停止后自动关闭，`stop` 和 `close` 效果相同 |
| `session_send`  | `to` 填完整 Session ID，`message` 填正文。每次发送都重新查找接收方                                                                                                                           |
| `workflow`      | 提供 `script` 或绝对路径 `scriptPath`，可带 `args`。恢复时再传 `resumeWorkflowId`，复用已完成的步骤                                                                                          |

`fork` 填来源会话的完整 ID。新会话从来源当前分支的固定快照开始，保留自己的身份、模型和 Group。可从已离线的 Subagent 继续调查。用 `/model-tiers` 配置模型档位；显式推理等级可选 `medium`、`xhigh`、`max`，省略时继承发起方的等级。

`started` 表示会话已上线且扩展接收了初始说明。需要确认 Peer 已接手时，请它主动回复。Subagent 在 Pi 完成重试、压缩及排队消息处理后交付，`success` 只说明执行正常结束。失败时查看错误和用量；正文截断时用 [pi-use] 按 Session ID 查看原文。未交付的结果会在恢复发起方时补交。

## 查历史和发私信

输入 `/sessions` 浏览在线和历史会话，或输入 `/sessions 关键词` 直接查看匹配结果。会话列表和分支都默认进入普通模式（`NORMAL`）。

| 按键                          | 普通模式                               |
| ----------------------------- | -------------------------------------- |
| `j/k`、`↓/↑`、`Tab/Shift+Tab` | 移动一项；`J/K` 移动七项               |
| `g/G`、`Home/End`             | 跳到首项或末项                         |
| `PgUp/PgDn`                   | 按页移动选中项                         |
| `/`、`f`、`i`                 | 编辑搜索词                             |
| `Enter`、`l`、`→`             | 查看当前分支；从命中项进入时定位到原文 |
| `h`、`Esc`、`←`               | 返回搜索结果，或关闭面板               |
| `q`、`Ctrl+C`                 | 从任意层级关闭面板                     |
| `Ctrl+T`                      | 筛选类型                               |
| `Ctrl+D/U`、`Ctrl+F/B`        | 滚动预览半页或一页                     |
| `Ctrl+R`                      | 重新获取在线状态和历史列表             |
| `Ctrl+S`                      | 给选中的在线会话写私信                 |
| `Ctrl+G`                      | 跳到对方的 Rex 窗格（如果有）          |

**搜索模式**下，导航键按普通文字输入。`Enter` 保留搜索结果并回到普通模式，再按一次打开选中项。`Esc` 或 `Ctrl+C` 取消本次编辑，恢复原来的搜索词和选中项。

**私信编辑器**用 `Enter` 发送，`Shift+Enter` 换行，`Esc` 取消。

青色 `←` 表示收到私信，紫色 `→` 表示发出私信，发送行的 `✓` 表示接收方已接受消息。绿色 `✓` 标记 Subagent 正常结束，红色 `✗` 标记异常。展开消息可查看完整 ID、Group 和工作目录。

有 Rex 窗格的 Peer 可以直接点名称跳转：fullscreen 模式下悬停后单击，regular 模式下在 macOS Rex 用 `⌘` + 单击。点击时按 Session ID 查找当前窗格。同一 ID 在多个窗口打开时，先关闭多余实例再跳转或发送。

跨 Rex session 跳转时，Pi 优先使用 `REX_CLIENT` 指定的客户端，其次使用当前窗格的 Owner。两者都没有时，只有一个候选 Rex App 才会跳转。多个设备同时连接且无法确定目标时，可在启动 Pi 前设置 `REX_CLIENT`。

无论从面板还是工具发送，私信都会唤醒空闲 Peer。对方正在工作时，消息在当前回复和工具调用结束后进入本轮对话。Peer 可以看到发送方 ID 和工作目录。后台 Subagent 收到补充指令，完成后仍向原委托方返回结果。

私信最长 16,384 个字符。发送成功表示接收端扩展已接受消息。仍在排队的消息可能随退出或切换会话而丢失。没有离线投递和自动重试。

## 从草稿引用原话

输入 `@`，从 All 按三次 `←` 或 `[` 切到 Pi。All 中的 Pi 候选只包含其他在线会话，Pi 标签还可查找其他已保存会话。用 `Space` 多选，`Alt+Space` 输入搜索词中的空格。

选中会话时按 `Enter` 插入 ID；选中消息时按 `Enter` 插入带来源的原文，`Ctrl+Y` 只插入 ID。`Ctrl+O` 查看上下文。确认后仍留在草稿中。

## 搜索范围

两个面板都按当前分支搜索已保存的消息，保留压缩前的原文。跨会话搜索最多展示 300 条消息，每个会话最多 8 条。进入目标会话后可以继续搜索。没有落盘记录的在线会话仍能收发私信。

预览最多显示 16,384 个字符。原文超过 65,536 个字符或单条记录超过 2 MiB 时，请用 `Ctrl+Y` 引用 ID。需要取回长消息、查看其他分支、分析工具执行结果或核对模型上下文时，使用 [pi-use]。

## 让其他会话找到你

在 `~/.pi/agent/profiles/<sessionId>.md` 用几句话说明工作内容和熟悉的领域。在 `/sessions` 搜索名称、Group 或项目路径。Group 名称允许 1–80 个字母、数字、下划线、短横线和点，不能以点开头。

原生会话保存在 `~/.pi/agent/sessions/`。协作身份记录在会话的 `pi-collaboration` 条目里。委托状态、结果交付记录和 Workflow 日志位于 `~/.pi/agent/collaboration/runs/<发起方 Session ID>/`。使用 `--agent-dir` 时这些路径随之改变。旧版本的任务目录不会自动导入。

[pi-use]: ../../tools/python/packages/pi-use/skills/pi-use/SKILL.md
[Workflow 脚本指南]: ../../workflow/subagent-workflow/skills/workflow-authoring/SKILL.md
[后台扩展]: ../../workflow/subagent-workflow/src/runner/resources.ts
