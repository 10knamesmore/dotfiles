# dotfiles

个人仓库，只支持 macOS 和 Linux。

- **禁止编写测试。** 用编译、类型检查和必要的实际运行验证。
- **不考虑兼容性。** 用户需求明确就直接改，不受公开 API 维护惯例约束。
- 编辑仓库源文件。生成物 `.gen/` 和本机状态 `.dots/` 不入库。

## 源码入口

| 任务 | 位置 |
| --- | --- |
| 用户配置 | `tree/home/` 映射到 `$HOME`。链接目标相同时，当前平台层 `home.linux/` 或 `home.macos/` 优先 |
| 共享 AI 配置 | 指令、skills、agents、commands 放在 `tree/home/.agents/`；[全局指令] 分发给 Pi 和 Codex |
| PATH 脚本 | `scripts/common/` 和 `scripts/<平台>/` 聚合到 `.gen/scripts/`，默认保留子目录 |
| 配置管理器 | `cli/dots/` 下的 Rust workspace：`dots` 负责 CLI 和执行，`dots-core` 负责映射和规划 |
| 独立程序 | `cli/programs/<程序名>/`，各自管理工具链、依赖和构建 |

## 修改配置

`tree/` 按目录结构声明链接。[默认规则]：每层一级目录逐项展开，更深的目录整体链接，文件直接链接。例如 `~/.config` 是真实目录，`~/.config/nvim` 是目录链接。

- 修改已链接的文件，或在已链接的目录内增删文件，**无需 sync**，按需重载应用。
- 增删或调整链接、修改 `.inject` 模板或 `copied_file` 源文件时，用 `sync` 应用变更。

例外写在 [dots.lua]，参数查 [Lua API]：

- 配置与本机数据共存时，用 `granularity` 的 `children` 模式逐项链接。`~/.pi/agent/` 的凭据、`settings.json` 和会话留在本机。
- 多处链接同一来源用 `distribute`，显式资源用 `dots.resource.*`，同步前的程序用 `dots.hook.before_sync`，安装清单用 `dots.install.*`。

配置只引用安装后路径或自身相对路径。`$DOTFILES_DIR` 指向仓库，`$DOTS_SCRIPTS` 指向聚合脚本目录。仅当程序读不到 shell 环境时用 `.inject` 模板（`{{ DOTFILES }}`、`{{ SCRIPTS }}`），不用 `*_TEMPLATE` 占位符。

Zsh 主配置改 [`.zshrc_dotfiles`]，它加载 `sync` 生成的 `~/.config/dots/env.zsh`。保留 `~/.zshrc` 中 `dots-env` 区块外的内容。

## 运行 dots

在仓库根目录运行。**即使资源无需变更，`sync` 也会在规划前执行 [hook]**，更新 Pi SDK（npm `latest`）和 lockfile、构建 Pi、准备 Python 环境。

| 命令 | 行为 |
| --- | --- |
| `./dots.sh status` | 只读查看资源计划，跳过 hook。有待执行变更就返回非零 |
| `./dots.sh sync --dry-run` | 仅预览 hook 和资源变更。预览完成且无阻塞项即成功 |
| `./dots.sh sync` | 执行 hook，应用资源变更。部分失败时仍将成功项写入 `.dots/state.json` |
| `./dots.sh forget <资源>` | 用 `status` 中的标识或路径移除管理记录，保留实际对象 |
| `./dots.sh install` | 补装系统包，安装或更新 Cargo 程序，不卸载。加 `--dry-run` 预览 |

新机先准备 `cc`、Cargo、Node 22.19+、pnpm 11.18 和适用的系统包管理器。克隆后进入仓库根目录，运行 `./bootstrap.sh` 构建 release 版 `dots`，依次执行 `install` 和 `sync`。

## 开发 Pi

扩展自行编写或 vendor，不用 Pi 官方扩展管理。`sync` 将 `pi/src/extensions/<组>/<名称>` 按原名链接到 `~/.pi/agent/extensions/`，名称跨组唯一。

- 共享 TUI 组件和交互放在 `pi/src/ui/`，共享配置放在 `pi/src/config/`。
- 新增 Node 原生能力时，在 `pi/src/native/` 的同一 crate 内添加 Rust 模块，一起编译为 `pi-native.node`。
- Python 工具的依赖和本地 SDK 由 uv 按 [pyproject.toml] 管理。
- 在子包 `package.json` 中用 `build` 或 `typecheck` 声明扩展专属的代码生成、编译和类型检查。pnpm workspace 的[根脚本]递归执行同名任务，无需在根脚本或 `dots.lua` 逐项登记。

在 `pi/` 下用 `pnpm typecheck` 检查类型。对运行时加载 `dist/` 等产物的扩展，改完源码用 `pnpm build` 重建。`pnpm fmt` 会对整个 workspace 执行写入式格式化。

[全局指令]: tree/home/.agents/AGENTS.md
[默认规则]: cli/dots/crates/dots-core/src/layer.rs#L129
[dots.lua]: dots.lua
[Lua API]: cli/dots/lua-api/dots.meta.lua
[`.zshrc_dotfiles`]: tree/home/.zshrc_dotfiles
[hook]: dots.lua#L21
[pyproject.toml]: pi/src/extensions/tools/python/pyproject.toml
[根脚本]: pi/package.json#L10
