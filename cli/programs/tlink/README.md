# tlink

在终端里输出可点击的文件位置、Pi Surface，或把一次点击送回正在运行的程序。链接通过 OSC 8 附在文字上，应用通过 `tlink://` URL 指定目标。终端仍然管理选区和滚动历史。

## 打开文件

在 dotfiles 仓库根目录运行：

```sh
tlink file dots.lua --line 36 --label '打开 dots.lua'
```

在 Rex 中用 ⌘+单击，在这套 Kitty 配置中用 Ctrl+单击。Rex 复用来源窗格右侧的 Neovim，找不到时新建分屏。Kitty 在来源窗口旁启动 Neovim。文件链接包含生成时的工作目录、绝对路径和可选行号；输出链接的程序可以退出，来源窗格仍需存在。

在 shell 中检查目标和打开时的错误：

```sh
tlink context
url=$(tlink file dots.lua --line 36 --url-only)
tlink open "$url"
```

`context` 返回 `origin` 和 `fileUrl`。`fileUrl` 是带来源参数的 URL 前缀，尚未包含文件位置。脚本也可用 `encode` 读取一个 JSON 对象，默认得到 URL，指定 `--label` 时得到带 OSC 8 的文字：

```sh
echo '{"action":"file.open","params":{"path":"dots.lua","line":36}}' | tlink encode
```

## 打开 Pi Surface

在运行 Pi 的 Rex 窗格或本机普通 shell 中生成链接。`--session` 填 Pi 会话的 UUID，`--id` 填 Surface 的 UUID，两者都保留连字符：

```sh
url=$(tlink surface --session 05ec1ef5-cbe4-4fd0-97bb-ef1f7c6e69cb \
  --id 3e73d973-c220-4b71-90bc-a0c41d3297f5 --url-only)
printf '%s\n' "$url"
```

普通 shell 输出：

```text
tlink://surface/3e73d973-c220-4b71-90bc-a0c41d3297f5?origin=local&session=05ec1ef5-cbe4-4fd0-97bb-ef1f7c6e69cb
```

Rex 中的链接使用 `origin=rex`，并自动带上服务器 `endpoint` 和窗格 `block`。Surface 链接只接受 `local` 和 `rex` 两种来源及对应字段。

直接运行 `tlink surface` 时，省略 `--url-only` 会输出可点击的 `Pi Surface`，可用 `--label` 自定义文字。通过 `tlink encode` 生成时，`action` 为 `surface`，`params` 包含 `session` 和 `id`。

在 Mac 上点击链接，或运行 `tlink open "$url"`。`Tlink.app` 和 `tlink open` 都会启动 `~/.local/bin/pi-surface`，将完整 URL 作为唯一参数传入。`open` 在进程启动后返回，不等待窗口打开。Linux 可以生成链接，打开 Surface 链接会报错。

## 安装与跨机使用

在输出链接和打开链接的机器上，分别从仓库根目录运行 `./dots.sh install` 和 `./dots.sh sync`。`install` 安装 `~/.local/bin/tlink`，`sync` 分发终端配置并在 macOS 注册后台应用。已有 Rex Server 可用 `rex config check && rex config reload` 加载 [open_file]。用 `rex actions` 确认动作已注册。

| 环境 | 点击入口 | 来源识别 |
| --- | --- | --- |
| Rex，macOS 客户端 | 系统打开 `Tlink.app` | `REX_BLOCK` 和 `rex whoami --json` 中的服务器标识 |
| Kitty，macOS 或 Linux | [open-actions.conf] 启动 `tlink open` | `KITTY_WINDOW_ID` 和 `~/.local/state/kitty/control-<id>.sock` |
| 普通 shell | 手动运行 `tlink open` | `local`，在当前终端运行 Neovim 或投递本机事件 |

跨机 Rex 需要在点击端的 `rex hosts --json` 中找到与来源 `tailscale.https.url` 相同的 endpoint。URL 不能指定任意远程命令或新的服务器地址。本机 Rex 也可用 `host_id` 识别自身。远端文件跳转依赖远端加载的 `open_file`；远端事件只要求运行中的 Receiver 和支持 Unix socket 转发的 Rex。

## 接收事件

Node 项目可像 [Pi UI] 一样通过 `link:` 引入 [TypeScript SDK]。以下示例打印一次性按钮，收到事件后释放监听器：

```ts
import { createLinks } from "@dotfiles/tlink";

const links = await createLinks();
const receiver = await links.listen();
try {
  const url = receiver.link("continue");
  console.log(`\x1b]8;;${url}\x1b\\[继续]\x1b]8;;\x1b\\`);
  for await (const { token } of receiver.events) {
    if (token === "continue") break;
  }
} finally {
  await receiver.close();
}
```

- `links.file(path, { cwd, line })` 同步返回 URL。渲染时调用它或 `receiver.link(token)` 无需启动子进程。
- `await links.callbacks({ onError })` 创建独立监听器。`register(fn)` 返回 `{ url, dispose }`，在组件更新时复用注册，移除按钮时调用 `dispose()`，结束时 `await callbacks.close()`。回调可能异步完成，关闭不会等待已在执行的回调。
- Rust 程序可以在 Tokio runtime 中直接用 [Receiver] 的 `bind()`、`link(token)`、`next()`。`Link::hyperlink(label)` 返回可写到终端的字符串。释放 Receiver 会移除 socket。

### 其他语言

启动一个 `tlink listen` 子进程，保持 stdin 管道打开，逐行读取 stdout。第一行形如：

```json
{"type":"ready","receiver":"d678498ee0504f4795d5ee98b5885a8c","urlTemplate":"tlink://event/d678498ee0504f4795d5ee98b5885a8c/{token}?origin=local"}
```

把 `{token}` 替换成 1–256 个 ASCII 字母、数字或 `_.~-`，整个 token 不能是 `.` 或 `..`。例如 `continue` 被激活后，stdout 会收到一行：

```json
{"type":"event","token":"continue"}
```

同一个 Receiver 可服务多个按钮。关闭 stdin 后，`listen` 删除 `~/.local/state/tlink/receivers/` 下的实例 socket 并退出。旧链接随之失效。能读取 URL 的人可能再次激活它，避免在 token 中放入敏感内容。

### 投递与排障

macOS 后台应用按目标排队，跨机事件按需启动 `rex forward`。转发空闲 90 秒后回收，应用在最后一次收到 URL 的 5 分钟后停止接收并等待任务结束。可用 `rex -S <主机> forward ls -A` 检查转发。

`tlink open` 成功表示 Receiver 收到了完整事件。回调是否存在、业务是否执行成功由接收程序决定。若出现 `event acknowledgement timed out`，程序可能已经收到事件；检查程序状态后再决定是否重复操作。tlink 不会自动重发。

[open_file]: ../../../tree/home/.config/rex/open-file.lua#L50
[open-actions.conf]: ../../../tree/home/.config/kitty/open-actions.conf
[Pi UI]: ../../../pi/src/ui/package.json
[TypeScript SDK]: sdk/typescript/index.ts
[Receiver]: src/receiver.rs
