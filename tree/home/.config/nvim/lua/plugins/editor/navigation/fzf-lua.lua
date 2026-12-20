-- fzf-lua 负责 LSP 定位、项目 grep 与文件查找。
-- 过滤由 fzf 进程执行，不阻塞 Neovim UI。
--
-- 交互模型：
--   · 始终在输入框打字过滤；上下用 ctrl-j/ctrl-k 或方向键，回车确认。
--   · ctrl-x 水平分屏 / ctrl-v 垂直分屏 / ctrl-t 新标签。
--   · files 里运行时切换：alt-i 显示被 ignore 的、alt-h 显示 hidden、alt-f 跟随软链。
--   · 预览滚动 ctrl-u/ctrl-d。
local ignore_globs = {
  "!.git",
  "!node_modules",
  "!target",
  "!.venv",
  "!__pycache__",
  "!.DS_Store",
}

-- 把 ignore_globs 拼成 fd 的 --exclude 串与 rg 的 -g '!…' 串
local function fd_excludes()
  local parts = {}
  for _, g in ipairs(ignore_globs) do
    parts[#parts + 1] = "--exclude " .. vim.fn.shellescape(g:sub(2)) -- 去掉前导 '!'
  end
  return table.concat(parts, " ")
end

local function rg_excludes()
  local parts = {}
  for _, g in ipairs(ignore_globs) do
    parts[#parts + 1] = "-g " .. vim.fn.shellescape(g)
  end
  return table.concat(parts, " ")
end

return {
  {
    "ibhagwan/fzf-lua",
    cmd = "FzfLua",
    opts = function(_, opts)
      local actions = require("fzf-lua.actions")
      ---@type fzf-lua.Config
      return vim.tbl_deep_extend("force", opts, {
        "telescope",
        fzf_opts = { ["--highlight-line"] = true },
        winopts = {
          height = 0.98,
          width = 0.98,
          treesitter = { enabled = true },
          preview = {
            layout = "flex",
            scrollbar = false,
            delay = 50,
          },
        },
        ---@diagnostic disable-next-line: missing-fields
        previewers = {
          builtin = {
            title_fnamemodify = function(title, width)
              title = vim.fn.fnamemodify(title, ":.")
              if not width or vim.fn.strdisplaywidth(title) <= width - 2 then
                return title
              end
              while title ~= "" and vim.fn.strdisplaywidth("…" .. title) > width - 2 do
                title = vim.fn.strcharpart(title, 1)
              end
              return "…" .. title
            end,
          },
        },
        keymap = {
          -- 内置 previewer（neovim buffer 预览）里的键
          builtin = {
            ["<C-u>"] = "preview-page-up",
            ["<C-d>"] = "preview-page-down",
          },
          -- 传给 fzf 进程的键
          fzf = {
            ["ctrl-u"] = "preview-page-up",
            ["ctrl-d"] = "preview-page-down",
            -- ctrl-q 全选并确认；alt-q 将选中项送入 quickfix。
            ["ctrl-q"] = "select-all+accept",
          },
        },
        files = {
          fd_opts = "--color=never --type f " .. fd_excludes(),
          hidden = true,
          follow = true,
          actions = {
            ["alt-i"] = { fn = actions.toggle_ignore, reuse = true, header = false },
            ["alt-h"] = { fn = actions.toggle_hidden, reuse = true, header = false },
            ["alt-f"] = { fn = actions.toggle_follow, reuse = true, header = false },
          },
        },
        grep = {
          rg_glob = false,
          file_icons = false,
          rg_opts = "--column --line-number --no-heading --color=always --smart-case --hidden "
            .. "--max-columns=4096 "
            .. rg_excludes(),
        },
        -- 不配置 ui_select，由 telescope-ui-select 保持 vim.ui.select ownership。
      })
    end,
    -- rhs 内联 require，只在按键时加载；静态属性访问同时保留 LuaLS provider 补全。
    keys = {
      -- ===== fzf-lua providers =====
      {
        "gd",
        function()
          require("fzf-lua").lsp_definitions()
        end,
        desc = "Goto Definition",
      }, -- jump1 默认单结果直跳
      {
        "gi",
        function()
          require("fzf-lua").lsp_implementations()
        end,
        desc = "Goto Implementations",
      },
      {
        "gr",
        function()
          require("fzf-lua").lsp_references({
            includeDeclaration = false,
            jump1 = true,
          })
        end,
        desc = "References",
        nowait = true,
      },
      {
        "<leader>ss",
        function()
          require("fzf-lua").lsp_document_symbols()
        end,
        desc = "Symbol",
      },
      {
        "<leader>sS",
        function()
          require("fzf-lua").lsp_live_workspace_symbols()
        end,
        desc = "Symbol (Workspace)",
      },
      -- grep_project 一次读取项目匹配行，再由 fzf 过滤内容列；ctrl-g 切换为每次输入重跑 rg 的 live-rg。
      -- 大仓库的初始空查询会读取大量行。
      {
        "<leader>/",
        function()
          require("fzf-lua").grep_project()
        end,
        desc = "Grep (fuzzy)",
      },
      {
        "<leader><space>",
        function()
          require("fzf-lua").files()
        end,
        desc = "Find Files",
      },
    },
  },
}
