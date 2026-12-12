# Pi Surface · macOS

点击 Pi 给出的 `tlink://surface/…` 链接，`tlink` 会把完整 URL 作为唯一参数传给
`~/.local/bin/pi-surface`。窗口底部显示连接状态、来源和版本。悬停在截断的消息上可查看更多错误信息。

## 在 Mac 上检查 App.tsx

在本目录使用 Rust 1.97+、macOS SDK 和 Cargo。依赖同级的 [tlink] 和 crates.io
的 NSH 0.9.0；编译 TSX 不需要 Node、npm、Xcode 工程或单独安装 NSH CLI。

```sh
cargo build --release --locked
./target/release/pi-surface --check < ../../../pi/src/extensions/tools/surface/apps/Inspector.tsx
```

`--check` 在隐藏的 AppKit 视图中执行源码并等待首屏，成功时退出码为 0。
此时 `host.params` 为 `{ title: "App.tsx", location: null }`，没有 Pi 连接，调用
`host.call` 会失败。只看编译后的 JavaScript 时，改用 `--compile`。两个命令都从 stdin
读取单个文件。

## 编写应用

`App.tsx` 需要自行调用 `mount`，根组件直接返回视图。下面的应用会显示窗口标题和当前文件路径。

```tsx
import { host, mount, signal, Text, View } from "nsh";

function App() {
  const location = signal(host.params.location);
  host.on("nvim.location", (next) => location.set(next));
  return (
    <View class="flex-1 p-4">
      <Text>{host.params.title}</Text>
      <Text>{location()?.path ?? "等待 Neovim"}</Text>
    </View>
  );
}

mount(App);
```

`host.params.location` 是启动时的快照，之后通过 `nvim.location` 更新；没有快照时为
`null`。启用了 Neovim 的应用可通过以下调用操作快照，`id` 来自快照本身。

| 调用 | 成功结果 |
| --- | --- |
| `await host.call("nvim.open", { id })` | `{ line }` |
| `await host.call("pi.attach", { id, comment })` | `{ number }`，内容已加入 Pi 草稿 |

每次调用都由宿主生成独立的 `requestId`。连接中断或等待超时后，宿主不会重新发送调用。
提交结果不确定时，先查看 Pi 草稿；应用宜在确认成功后再清空评论。可参考 [Inspector]。

## 编译与运行边界

- Pi 只传 UTF-8 TSX 源码，最多 1 MiB。Mac 用本机 `pi-surface --compile` 子进程调用
  `nsh_bundler::compile_module`，限时 10 秒。它移除类型、编译 JSX，不做 TypeScript 类型检查。
- [编译器] 用 Oxc 检查源码和生成的 ES module。源码只能静态导入或转出 `nsh`、`nsh/base`；
  生成代码还可引用 JSX 辅助模块 `nsh:rt`。动态 `import()`、`require`、TypeScript 的
  `import =` 和 `import()` 类型语法、相对路径、URL 和其他模块都会被拒绝。没有资源目录或分包目录。
- 宿主仅加载本机生成的 `Bundle::source`。NSH 的 `harden` 禁用 `eval` 和函数构造器。
  声明与授权均从空的 [Capabilities] 开始，只加入上表两个动作。应用无权自行读取本地文件、
  发起网络请求、加载远程媒体、打开外部 URL 或 WebView、执行程序、读取剪贴板或创建窗口。
  用户主动输入、粘贴或拖放的内容仍可能传给视图。存储仅在内存中，图片磁盘缓存关闭。
- [VM 限额]：QuickJS 堆 64 MiB，栈 4 MiB，加载 3 秒，单次回调 500 毫秒，最多 20,000
  个节点、1,000,000 个操作值、100,000 条画布操作。原生布局与绘制也消耗系统资源。
  这些约束由 NSH 运行时实施，宿主进程本身没有启用 macOS App Sandbox。

## 重连和关闭

同一台主机、Pi 会话和 Surface 共用窗口。本机 Rex 与 `origin=local` 共用主机身份。
远端主机由 `tlink::rex_host` 解析，连接通过 Rex 转发。唤醒旧窗口和转发使用
`/tmp/pi-surface-<uid>/` 下的私有 Unix socket；关闭后会移除 socket，保留锁文件。

断线期间窗口保留，宿主自动重连。相同 `revision` 不会重载应用；新版本在隐藏视图中完成挂载后
才替换原视图。编译或初始加载失败时仍可使用旧版。**换版成功或关闭窗口会丢弃应用的内存状态**，
包括尚未提交的评论。关闭窗口会结束当前的 Rex 转发。

[tlink]: ../tlink/src/lib.rs
[Inspector]: ../../../pi/src/extensions/tools/surface/apps/Inspector.tsx
[编译器]: src/compiler.rs
[Capabilities]: https://docs.rs/nsh-core/0.9.0/nsh_core/access/struct.Capabilities.html
[VM 限额]: src/compiler.rs#L19
