# Pi Surface

在 Pi 中运行 `/surface`，Mac 会打开 [Neovim Inspector]。在配对的 Neovim 选择代码，检查窗口底部的引用预览，输入评论，点「加入 Pi 草稿」。回到原 Pi 会话，可以编辑或删除 `[#N]` 批注，再自行发送。未配对时运行 `/nvim` 选择实例。

## 打开和恢复

| 在交互式 Pi 中输入        | 结果                                                        |
| ------------------------- | ----------------------------------------------------------- |
| `/surface`                | 新建 Inspector，允许它查看配对的 Neovim、跳转和添加草稿批注 |
| `/surface ./Estimate.tsx` | 将一个 NSH 应用复制到当前会话并打开，默认无 Neovim 权限     |
| `/surface list`           | 显示当前会话的应用 ID、标题和加载状态                       |
| `/surface <应用 ID>`      | 从当前终端重新生成链接，打开或聚焦已有窗口                  |

Pi 和 Neovim 可以在无桌面的 Linux 上运行。在 Mac 的 Rex 中连到该主机，确保两端都装有新版 `tlink`，Mac 还需要 [pi-surface] 和已注册的 Tlink.app。在仓库根目录用 `./dots.sh install` 安装程序、`./dots.sh sync` 分发扩展与配置。已有 Pi 运行 `/reload`，已有 Neovim 重新启动以加载 [桥接代码]。

如果 `rex open` 无法选定 Mac 客户端，直接点击 Pi 中的打开链接，或检查 Rex 的 `REX_CLIENT`。换过 Rex 窗格后用 `/surface <应用 ID>` 从新窗格打开。远端窗口依赖原 Pi 会话提供数据，退出 Pi 会断开连接。恢复原会话后，窗口自动尝试重连。

## 用 Agent 生成应用

1. 新建单个 NSH `.tsx` 文件，静态导入 `nsh` 或 `nsh/base`，用 `mount(App)` 挂载。每个组件挂载时执行一次，在 JSX 绑定里读取 `signal`，通过 `.set()` 更新。下面的应用无需数据权限，计数只在 Mac 上进行。

   ```tsx
   import { mount, signal, Text, View } from "nsh";
   import { Button } from "nsh/base";

   function Estimate() {
     const units = signal(12);
     return (
       <View class="flex-1 justify-center p-6 gap-4">
         <Text>{`${units()} 件，合计 ¥${units() * 42}`}</Text>
         <Button onPress={() => units.set(units() + 1)}>
           <Text>增加一件</Text>
         </Button>
       </View>
     );
   }

   mount(Estimate);
   ```

2. 调用 `surface` 工具，传入 `{"path":"./Estimate.tsx","title":"计价器"}`。Pi 会显示可点击的链接。省略路径会使用 Inspector；需要 Neovim 数据的自定义应用传 `"neovim": true`，Pi 会询问用户授权。授权覆盖本应用后续的源码更新。
3. 修改返回的 `path` 指向的 **App.tsx**。它位于 Pi 主机的 `<agentDir>/surfaces/<会话 ID>/<应用 ID>/`，同目录的 `surface.json` 记录标题与权限。原始文件只在发布时读取一次。源码上限为 1 MiB。加载成功会替换整个视图并重置窗口内的状态，包括未提交的评论；更新前先让用户保存重要输入。
4. 用 `{"inspect":true}` 查看连接数、源码版本和加载错误。编译或挂载失败时，上一个可用版本继续运行。Mac 上也可用 `pi-surface --check < App.tsx` 检查无数据的首屏。详见 [宿主限制]。

## Neovim 数据和操作

`host.params.title` 是窗口标题。先读取 `host.params.location`，再用 `host.on("nvim.location", callback)` 接收后续快照。无权限、尚未配对或当前为特殊缓冲区时值为 `null`。

| 快照字段                     | 含义                                                              |
| ---------------------------- | ----------------------------------------------------------------- |
| `id`、`version`              | 此次快照的引用 ID、缓冲区的 `changedtick`                         |
| `path`、`line`、`modified`   | 文件路径、光标行、是否有未保存的改动                              |
| `first`、`last`、`selection` | 引用的起止行和可选的选区信息；没有选区时引用光标行                |
| `text`、`tooLarge`           | 实际要附加的文本；超过 256 行或 32 KiB 时禁止附加                 |
| `start`、`preview`           | 从 `start` 行开始的内容，最多含光标前后各六行；超过 64 KiB 时省略 |

所有行号从 1 开始。请在用户明确操作时调用 `host.call("nvim.open", { id })` 或 `host.call("pi.attach", { id, comment })`。前者校验原缓冲区及版本后移动光标，后者使用 Pi 保留的快照并返回 `{ number }`。应用不能自行提交路径、代码正文或向模型发送消息。

Pi 为当前配对保留最近 128 个快照。重新配对、重载 Pi 或快照被淘汰后，旧引用会失效。Inspector 输入评论时自动固定目标；需要更换时点「改用当前快照」并核对预览。网络中断后未确认的操作不会自动重发，先核对 Pi 草稿。

[Neovim Inspector]: apps/Inspector.tsx
[pi-surface]: ../../../../../cli/programs/pi-surface/README.md
[宿主限制]: ../../../../../cli/programs/pi-surface/README.md#编译与运行边界
[桥接代码]: ../../../../../tree/home/.config/nvim/lua/builtins/pi-bridge/lua/pi_bridge/init.lua
