# Pi 在 Rex 中的上下文

在 Rex 窗格中启动 Pi TUI，发送消息后可用 `/context` 查看系统提示中的 `<rex>`。Pi 在会话启动时查询一次当前窗格的 Rex Host，后续请求复用结果。客户端、窗格 ID 和布局按需通过 `rex` 查询。

`Host ID` 取自窗格的 `host_id`。与当前 Rex Server 的 `host_id` 相同时，`Host` 显示 `local`；否则按 `hosts.list` 中的 `host_id` 查找 Label，找不到时显示 `remote`。查询窗格失败时跳过整个 section。

首次明确任务时，提示会引导模型用 `rex session rename` 为 Rex session 命名。已有名称符合任务时保留。共享同一 Rex session 的所有标签页和 Peer 都会看到新名称。
