# shell-highlight

Pi 和 Zsh 共用的 Shell 命令高亮。支持 macOS 和 Linux，构建需要 Rust、Cargo 和 C 编译器。Tree-sitter 语法随程序编译，使用时不需要 Node.js 或 Python 解释器。

## 安装和更新

仓库根目录的 `./dots.sh install` 会安装 `~/.local/bin/shell-highlight`。只更新高亮时，在仓库根目录运行：

```sh
cargo install --locked --force --path cli/programs/shell-highlight --root ~/.local
(cd pi && pnpm build)
```

[Zsh] 使用 `shell-highlight zsh`，通过 `zle -F` 异步读取结果。移动光标时复用已有高亮，输入变化后只应用与当前命令匹配的结果。[Pi] 的原生模块直接链接 Rust 库。更新后重新打开 Zsh 和 Pi。

[Neovim] 独立使用原生 Tree-sitter 和 [Bash 查询]，解析器由 [nvim-treesitter 配置] 安装。修改 Neovim 的 Lua 规则和查询后，重启 Neovim 即可。

## 查看效果

在 Zsh 输入以下命令，或在 Neovim 打开 `sh`、`bash`、`zsh` 文件：

```sh
rg -n -g '*.ts' '^(foo|bar)\d+$' ./src
command grep -E '^(foo|bar)[0-9]+$' file
git -C ./repo log --oneline
node --input-type=module <<'JS'
const name = "world";
console.log(`hello ${name}`);
JS
```

`-g` 的值是文件筛选条件，正则高亮只应用于搜索模式。`-F` 按纯文本搜索。交互式 Zsh 中，`grep` 的别名为 `rg` 时按 `rg` 解析；`command grep` 和 `/usr/bin/grep` 使用 grep 规则。高亮不执行输入的命令，也不验证表达式是否能被实际的搜索引擎接受。

## Heredoc 的语言选择

Pi、Zsh 和 Neovim 按下列顺序选择第一个能识别的语言。都无法识别时保留 Shell 原有的高亮。

| 优先级 | 依据 | 示例 | 正文高亮 |
| --- | --- | --- | --- |
| 1 | 分隔符，忽略大小写 | `cat <<'TSX'` | TSX |
| 2 | 标准输出目标的扩展名 | `cat > App.jsx <<'EOF'` 或 `cat <<'EOF' >> App.jsx` | JSX |
| 3 | 从标准输入读取脚本的解释器 | `python3 - <<'EOF'` | Python |

三端都支持 Bash、Python、JavaScript、JSX、TypeScript、TSX、JSON、CSS、HTML 和 Rust。Neovim 还可以使用本机已安装的其他 Tree-sitter 解析器。

分隔符加单引号可避免 Shell 展开正文中的变量和命令替换。语言标记只控制高亮，例如 `node <<'TSX'` 不会让 Node.js 自动编译 TSX。

## 查看 Zsh 的高亮区间

```sh
printf '%s\0' "0grep 'a|b'" "1grep 'a|b'" | shell-highlight zsh
```

每个请求以 `0`（普通 grep）或 `1`（grep 是 rg 的别名）开始，以 NUL 结尾。每个响应占一行，用分号分隔各段 `起始字符 结束字符 高亮类型`。位置从 0 开始，不含结束位置。

[Neovim]: ../../../tree/home/.config/nvim/lua/config/shell_highlight.lua
[Bash 查询]: ../../../tree/home/.config/nvim/after/queries/bash/injections.scm
[nvim-treesitter 配置]: ../../../tree/home/.config/nvim/lua/plugins/languages/core/treesitter.lua#L36
[Zsh]: ../../../tree/home/.config/zsh/command-highlights.zsh
[Pi]: ../../../pi/src/native/src/highlight.rs
