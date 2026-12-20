local api, ts = vim.api, vim.treesitter

local function on_filetype(group, attach)
  local function refresh()
    for _, buf in ipairs(api.nvim_list_bufs()) do
      if api.nvim_buf_is_loaded(buf) and vim.bo[buf].filetype ~= "" then
        attach(buf, true)
      end
    end
  end
  local id = api.nvim_create_augroup(group, { clear = true })
  api.nvim_create_autocmd("FileType", {
    group = id,
    callback = function(ev)
      attach(ev.buf, false)
    end,
  })
  api.nvim_create_autocmd("User", { group = id, pattern = "TSParsersChanged", callback = refresh })
  refresh()
end

-- 插件在任务开始前触发 TSUpdate；等文件写完再刷新查询和已打开的 buffer。
local function refresh_after(task)
  task:await(vim.schedule_wrap(function(err)
    if err then
      require("utils").error(tostring(err), { title = "Treesitter" })
    end
    ts.query.get:clear()
    api.nvim_exec_autocmds("User", { pattern = "TSParsersChanged" })
  end))
end

local function parser_commands(TS)
  local function command(name, run, install)
    api.nvim_create_user_command(name, function(args)
      refresh_after(run(args.fargs, { force = args.bang, generate = name == "TSInstallFromGrammar", summary = true }))
    end, {
      nargs = name == "TSUpdate" and "*" or "+",
      bang = install,
      bar = true,
      complete = function(prefix)
        return vim.tbl_filter(function(lang)
          return lang:find(prefix, 1, true) ~= nil
        end, install and TS.get_available() or TS.get_installed())
      end,
    })
  end
  command("TSInstall", TS.install, true)
  command("TSInstallFromGrammar", TS.install, true)
  command("TSUpdate", TS.update, false)
  command("TSUninstall", TS.uninstall, false)
end

return {
  -- nvim-treesitter - 核心解析器
  {
    "nvim-treesitter/nvim-treesitter",
    branch = "main",
    version = false,
    build = function()
      local ok, TS = pcall(require, "nvim-treesitter")
      if not ok or not TS.get_installed then
        local Util = require("utils")
        Util.error("Please restart Neovim and run `:TSUpdate` to use `nvim-treesitter` **main** branch.")
        return
      end
      local Util = require("utils")
      Util.treesitter.build(function()
        refresh_after(TS.update(nil, { summary = true }))
      end)
    end,
    event = { "BufReadPost", "BufNewFile", "BufWritePre", "VeryLazy" },
    ft = { "sh", "bash", "zsh" },
    cmd = { "TSUpdate", "TSInstall", "TSInstallFromGrammar", "TSLog", "TSUninstall" },
    opts_extend = { "ensure_installed" },
    ---@class TSConfig
    opts = {
      -- 启用功能
      indent = { enable = true },
      highlight = { enable = true },

      -- 确保安装的 parser
      ensure_installed = {
        "bash",
        "c",
        "diff",
        "html",
        "javascript",
        "jsdoc",
        "json",
        "lua",
        "luadoc",
        "luap",
        "markdown",
        "markdown_inline",
        "printf",
        "python",
        "query",
        "regex",
        "toml",
        "tsx",
        "typescript",
        "vim",
        "vimdoc",
        "xml",
        "yaml",
      },
    },
    ---@param opts TSConfig
    config = function(_, opts)
      local ok, TS = pcall(require, "nvim-treesitter")
      if not ok then
        return
      end

      -- 设置 treesitter
      TS.setup(opts)

      local Util = require("utils")
      parser_commands(TS)
      local indent = "v:lua.require'nvim-treesitter'.indentexpr()"
      on_filetype("treesitter_config", function(buf, refresh)
        local bo = vim.bo[buf]
        local lang = ts.language.get_lang(bo.filetype)
        local available = Util.treesitter.have(bo.filetype)
        local function enabled(feat, query)
          local f = opts[feat] or {}
          return available
            and f.enable ~= false
            and not (type(f.disable) == "table" and vim.tbl_contains(f.disable, lang))
            and ts.query.get(lang, query) ~= nil
        end

        local active = ts.highlighter.active[buf]
        if active and vim.b[buf].ts_config_lang == active.tree:lang() and (active.tree:lang() ~= lang or refresh) then
          if refresh and lang == "bash" then
            active.tree:invalidate(true)
          end
          ts.stop(buf)
        end
        if enabled("highlight", "highlights") then
          ts.start(buf, lang)
          vim.b[buf].ts_config_lang = lang
        elseif vim.b[buf].ts_config_lang then
          ts.stop(buf)
          vim.b[buf].ts_config_lang = nil
        end
        if bo.indentexpr == "" or bo.indentexpr == indent then
          bo.indentexpr = enabled("indent", "indents") and indent or ""
        end
      end)

      -- 安装缺失的 parser
      local installed = TS.get_installed("parsers")
      local install = vim.tbl_filter(function(lang)
        return not vim.list_contains(installed, lang)
      end, opts.ensure_installed or {})

      if #install > 0 then
        Util.treesitter.build(function()
          refresh_after(TS.install(install, { summary = true }))
        end)
      end
    end,
  },

  -- nvim-treesitter-textobjects - 文本对象支持
  {
    "nvim-treesitter/nvim-treesitter-textobjects",
    branch = "main",
    event = "VeryLazy",
    opts = {
      move = {
        enable = true,
        set_jumps = true, -- 是否在跳转列表中设置跳转
        -- buffer-local 按键映射
        keys = {
          goto_next_start = {
            ["]f"] = "@function.outer",
            ["]c"] = "@class.outer",
            ["]a"] = "@parameter.inner",
          },
          goto_next_end = { ["]F"] = "@function.outer", ["]C"] = "@class.outer", ["]A"] = "@parameter.inner" },
          goto_previous_start = {
            ["[f"] = "@function.outer",
            ["[c"] = "@class.outer",
            ["[a"] = "@parameter.inner",
          },
          goto_previous_end = {
            ["[F"] = "@function.outer",
            ["[C"] = "@class.outer",
            ["[A"] = "@parameter.inner",
          },
        },
      },
    },
    config = function(_, opts)
      local ok, TS = pcall(require, "nvim-treesitter-textobjects")
      if not ok or not TS.setup then
        local Util = require("utils")
        Util.error("Please use `:Lazy` and update `nvim-treesitter`")
        return
      end
      TS.setup(opts)

      local owned = setmetatable({}, { __mode = "k" })
      on_filetype("treesitter_textobjects", function(buf)
        for _, mode in ipairs({ "n", "x", "o" }) do
          for _, map in ipairs(api.nvim_buf_get_keymap(buf, mode)) do
            if owned[map.callback] then
              vim.keymap.del(mode, map.lhs, { buffer = buf })
            end
          end
        end
        local ft = vim.bo[buf].filetype
        local Util = require("utils")
        if not (vim.tbl_get(opts, "move", "enable") and Util.treesitter.have(ft)) then
          return
        end
        local objects = ts.query.get(ts.language.get_lang(ft), "textobjects")
        if not objects then
          return
        end
        ---@type table<string, table<string, string>>
        local moves = vim.tbl_get(opts, "move", "keys") or {}

        for method, keymaps in pairs(moves) do
          for key, query in pairs(keymaps) do
            local desc = query:gsub("@", ""):gsub("%..*", "")
            desc = desc:sub(1, 1):upper() .. desc:sub(2)
            desc = (key:sub(1, 1) == "[" and "Prev " or "Next ") .. desc
            desc = desc .. (key:sub(2, 2) == key:sub(2, 2):upper() and " End" or " Start")
            if vim.list_contains(objects.captures, query:sub(2)) then
              local action = ("<Cmd>lua require('nvim-treesitter-textobjects.move').%s('%s', 'textobjects')<CR>"):format(
                method,
                query
              )
              local function move()
                if vim.wo.diff and key:find("[cC]") then
                  return key
                end
                return action
              end
              owned[move] = true
              vim.keymap.set({ "n", "x", "o" }, key, move, {
                expr = true,
                buffer = buf,
                desc = desc,
                silent = true,
              })
            end
          end
        end
      end)
    end,
  },

  -- nvim-ts-autotag - 自动闭合 HTML/JSX 标签
  {
    "windwp/nvim-ts-autotag",
    event = { "BufReadPost", "BufNewFile", "BufWritePre" },
    ---@module "nvim-ts-autotag"
    ---@type nvim-ts-autotag.PluginSetup
    opts = {},
  },
}
