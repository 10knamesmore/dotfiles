local sql_ft = { "sql", "mysql", "plsql" }

vim.g.omni_sql_default_compl_type = "syntax"

local function has_dialect(dir)
  for _, name in ipairs({ ".sqlfluff", "pyproject.toml", "setup.cfg", "tox.ini", "pep8.ini" }) do
    local file = io.open(dir .. "/" .. name)
    if file then
      local section = name == "pyproject.toml" and "tool.sqlfluff.core" or "sqlfluff"
      local current
      for line in file:lines() do
        if line:match("^%s*%[") then
          current = line:match("^%s*%[([^%]]+)%]")
        elseif current == section and line:match("^%s*dialect%s*=") then
          file:close()
          return true
        end
      end
      file:close()
    end
  end
end

local function sqlfluff_args(command, buf)
  local args = { command }
  if command == "lint" then
    table.insert(args, "--format=json")
  end
  local path = vim.api.nvim_buf_get_name(buf)
  if path ~= "" then
    vim.list_extend(args, { "--stdin-filename", path })
  end
  for dir in vim.fs.parents(path ~= "" and path or vim.fn.getcwd() .. "/stdin.sql") do
    if has_dialect(dir) then
      return vim.list_extend(args, { "-" })
    end
  end
  local dialect = ({ mysql = "mysql", plsql = "oracle" })[vim.bo[buf].filetype] or "ansi"
  return vim.list_extend(args, { "--dialect", dialect, "-" })
end

return {
  {
    "tpope/vim-dadbod",
    cmd = "DB",
  },

  {
    "kristijanhusak/vim-dadbod-completion",
    dependencies = "vim-dadbod",
    ft = sql_ft,
  },

  {
    "kristijanhusak/vim-dadbod-ui",
    cmd = { "DBUI", "DBUIToggle", "DBUIAddConnection", "DBUIFindBuffer" },
    dependencies = "vim-dadbod",
    keys = {
      { "<leader>D", "<cmd>DBUIToggle<CR>", desc = "Toggle DBUI" },
    },
    init = function()
      local data_path = vim.fn.stdpath("data")

      vim.g.db_ui_auto_execute_table_helpers = 1
      vim.g.db_ui_save_location = data_path .. "/dadbod_ui"
      vim.g.db_ui_show_database_icon = true
      vim.g.db_ui_tmp_query_location = data_path .. "/dadbod_ui/tmp"
      vim.g.db_ui_use_nerd_fonts = true
      vim.g.db_ui_use_nvim_notify = true

      -- NOTE: The default behavior of auto-execution of queries on save is disabled
      -- this is useful when you have a big query that you don't want to run every time
      -- you save the file running those queries can crash neovim to run use the
      -- default keymap: <leader>S
      vim.g.db_ui_execute_on_save = false
    end,
  },

  -- Treesitter
  {
    "nvim-treesitter/nvim-treesitter",
    optional = true,
    ---@module "nvim-treesitter"
    ---@type TSConfig | {ensure_installed: string[]}
    opts = { ensure_installed = { "sql" } },
  },

  -- Edgy integration
  {
    "folke/edgy.nvim",
    optional = true,
    opts = function(_, opts)
      opts.right = opts.right or {}
      table.insert(opts.right, {
        title = "Database",
        ft = "dbui",
        pinned = true,
        width = 0.3,
        open = function()
          vim.cmd("DBUI")
        end,
      })

      opts.bottom = opts.bottom or {}
      table.insert(opts.bottom, {
        title = "DB Query Result",
        ft = "dbout",
      })
    end,
  },

  -- blink.cmp integration
  {
    "saghen/blink.cmp",
    optional = true,
    ---@module "blink.cmp"
    ---@type blink.cmp.Config
    opts = {
      sources = {
        per_filetype = {
          sql = { "dadbod", inherit_defaults = true },
          mysql = { "dadbod", inherit_defaults = true },
          plsql = { "dadbod", inherit_defaults = true },
        },
        providers = {
          dadbod = { name = "Dadbod", module = "vim_dadbod_completion.blink" },
        },
      },
    },
  },

  -- Linters & formatters
  {
    "mason-org/mason.nvim",
    ---@module "mason"
    ---@type MasonSettings | {ensure_installed: string[]}
    opts = { ensure_installed = { "sqlfluff" } },
  },
  {
    "mfussenegger/nvim-lint",
    optional = true,
    opts = function(_, opts)
      opts.linters = opts.linters or {}
      opts.linters.sqlfluff = function()
        local linter = vim.deepcopy(require("lint.linters.sqlfluff"))
        linter.args = sqlfluff_args("lint", 0)
        return linter
      end
      for _, ft in ipairs(sql_ft) do
        opts.linters_by_ft[ft] = opts.linters_by_ft[ft] or {}
        table.insert(opts.linters_by_ft[ft], "sqlfluff")
      end
    end,
  },
  {
    "stevearc/conform.nvim",
    optional = true,
    opts = function(_, opts)
      opts.formatters.sqlfluff = {
        args = function(_, ctx)
          return sqlfluff_args("format", ctx.buf)
        end,
        require_cwd = false,
      }
      for _, ft in ipairs(sql_ft) do
        opts.formatters_by_ft[ft] = opts.formatters_by_ft[ft] or {}
        table.insert(opts.formatters_by_ft[ft], "sqlfluff")
      end
    end,
  },
}
