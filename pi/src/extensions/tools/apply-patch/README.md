# apply_patch

默认与内置 `edit`、`write` 同时提供，也可通过个人配置替换它们。

## 工具选择

在 `~/.pi/agent/config.json` 中设置：

```json
{
  "apply-patch": {
    "replaceEditAndWrite": true
  }
}
```

默认值为 `false`，不干预原有工具选择。设为 `true` 后，扩展在 session 启动时从活动工具中移除 `edit`、`write`，其他工具不变；若 `apply_patch` 本身未启用，则不移除它们。显式 CLI 工具筛选仍然有效。

开启可通过 `/reload` 应用。关闭后重启 Pi，按原有工具配置重新初始化；关闭配置不会在当前会话强制重新启用工具。

## 运行依赖

PATH 中必须有 `codex`。扩展通过 `codex --codex-run-as-apply-patch <patch>` 调用本机补丁引擎，不启动 Codex agent，不调用模型，也不需要登录。`dots` 不安装 Codex；没有该命令时工具调用失败，不切换实现。

支持 Add / Delete / Update / Move、多文件、多 hunk、上下文定位和 EOF 标记。文件操作语义由本机 Codex 版本决定。失败或取消不回滚已完成的写入。

调用按顺序执行，并为所有源路径和移动目标获取 Pi 的文件修改队列，与 `edit`、`write` 共享同文件串行化。锁覆盖执行前后的文件内容快照；只将生成的差异保存在工具结果中，不保留完整快照。

## 模型接口

- Pi 内部参数：`{ input: string }`。
- `constrainedSampling` 使用 Codex 的 Lark grammar。Pi 对声明支持 grammar tools 的模型发送 custom/freeform 工具；其余模型收到上述 JSON 参数。
- description 区分这两种输入形式；patch 语法通过 `promptGuidelines` 提供。
- 不提供 Codex 的多环境选择或审批沙箱。

## 调用显示

`Patch` 默认列出文件和增删行数。`Edit`、`Move`、`Delete`、`New` 分别表示修改、移动、删除和新建。单文件直接显示在标题里；多文件时，标题汇总文件数和增删行数，下方每个文件各占一行，长路径自动换行。

- 点击箭头、操作名或行尾空白只展开该文件的完整 diff，点击 diff 可以收起。没有内容变化的纯移动不显示箭头。多文件的汇总标题不控制折叠。`Ctrl+O` 统一切换所有工具和文件。
- `[args]` 展示原始补丁。`[copy diff]` 复制执行前后快照生成的完整 unified diff，包含文件头，不受折叠影响。没有实际变更时不提供 diff 复制。
- 点击仍存在的文件名，跳到文件的首处变更。移动只链接目标路径。regular 模式在 Rex 用 ⌘+单击，在 Kitty 用 Ctrl+单击。

生成时按完整行增量更新预览。未完成的路径或代码行等到换行或参数接收结束后再显示。此时不读取目标文件，预览中没有文件行号。

执行结束后仅显示快照中确认的变化。展开时，删除行和上下文使用修改前行号，新增行使用修改后行号。移动到新路径显示为 `Move 源路径 → 目标路径`，纯移动只显示路径。覆盖已有文件或同一路径参与多次操作时，按路径分别显示执行前后的净变化。

`Failed` 或 `Interrupted` 时仍可查看已发生的变更和诊断。若执行后某个文件无法读取，诊断会列出无法核实的路径，其他文件的变更照常显示。

## 开发

Pi 从 `index.ts` 加载扩展，`#presentation` 指向[渲染代码]编译出的 `dist/presentation.js`。修改 TSX 或其依赖后，在 `pi/` 下运行 `pnpm --filter @dotfiles/pi-apply-patch build`，成功后执行 `/reload`。持续编译用 `pnpm --filter @dotfiles/pi-apply-patch watch`。

## 来源

`apply_patch.lark` 原样来自 [OpenAI Codex](https://github.com/openai/codex/blob/ce0323f2f2d3b25e82806cd555237da3db4e1897/codex-rs/core/assets/tools/apply_patch.lark)，Copyright 2025 OpenAI，Apache-2.0，许可证见 `LICENSE.codex`。

[渲染代码]: presentation.tsx
