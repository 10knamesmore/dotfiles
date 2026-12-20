-- Quickshell / QML：语法高亮、Qt 6 语言服务与格式化。
local function qt_tool(name)
  local path = vim.fn.exepath(name)
  if path ~= "" then
    return path
  end
  local qt6 = "/usr/lib/qt6/bin/" .. name
  return vim.fn.executable(qt6) == 1 and qt6 or name
end

return {
  {
    "nvim-treesitter/nvim-treesitter",
    -- 不写死在这里的话，qmljs.so 就只能靠手动 :TSInstall，换机即失。
    ---@module "nvim-treesitter"
    ---@type TSConfig | {ensure_installed: string[]}
    opts = { ensure_installed = { "qmljs", "qmldir" } },
  },

  {
    "neovim/nvim-lspconfig",
    opts = {
      servers = {
        qmlls = {
          -- mason 没有 qmlls 包，走系统 Qt。
          mason = false,
          -- -E：额外读取 QML_IMPORT_PATH 中的 import 路径。
          cmd = { qt_tool("qmlls"), "-E" },
          -- 默认只有 .git。QuickShell 配置目录未必是独立 repo，
          -- 补上 qmlls 自己的配置文件和入口文件作为标记。
          root_markers = { ".qmlls.ini", "shell.qml", ".git" },
        },
      },
    },
  },

  {
    "stevearc/conform.nvim",
    optional = true,
    ---@module "conform"
    ---@type conform.setupOpts
    opts = {
      formatters_by_ft = {
        qml = { "qmlformat" },
      },
      formatters = {
        qmlformat = {
          command = qt_tool("qmlformat"),
        },
      },
    },
  },
}
