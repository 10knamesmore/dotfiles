-- 项目 TODO 管理
return {
  {
    "folke/which-key.nvim",
    keys = {
      {
        "t",
        function()
          local project_dir = utils.path.get_root()
          local file = project_dir .. "/" .. ".todo.md"
          local current_file_path = vim.api.nvim_buf_get_name(0)
          if current_file_path == file then
            return
          end

          Snacks.scratch.open({
            file = file,
            name = "TODO: " .. file,
          })
        end,
        desc = "Project TODO",
      },
    },
  },
  {
    "bngarren/checkmate.nvim",
    ft = "markdown", -- Lazy loads for Markdown files matching patterns in 'files'
    opts = function(_, opts)
      ---@type checkmate.Config
      return vim.tbl_deep_extend("force", opts, {
        enabled = true,
        notify = true,
        -- Default file matching:
        --  - Any `todo` or `TODO` file, including with `.md` extension
        --  - Any `.todo` extension (can be ".todo" or ".todo.md")
        -- To activate Checkmate, the filename must match AND the filetype must be "markdown"
        files = {
          "todo",
          "TODO",
          "todo.md",
          "TODO.md",
          "*.todo",
          "*.todo.md",
        },
        log = {
          level = "warn",
          use_file = true,
        },
        keys = {
          ["<leader>tn"] = {
            rhs = function()
              require("checkmate").create()
            end,
            desc = "New",
            modes = { "n" },
          },
          ["<leader>ta"] = {
            rhs = function()
              require("checkmate").archive()
            end,
            desc = "Archive",
            modes = { "n" },
          },
          ["<leader>tt"] = {
            rhs = function()
              require("checkmate").select_todo()
            end,
            desc = "Select TODO",
            modes = { "n", "v" },
          },
          ["<C-a>"] = {
            rhs = function()
              require("checkmate").toggle_metadata("done")
            end,
            desc = "Toggle @done",
            modes = { "n", "v" },
          },
        },
        default_list_marker = "-",
        ui = {
          picker = "telescope",
        },
        todo_states = {
          -- we don't need to set the `markdown` field for `unchecked` and `checked` as these can't be overriden
          ---@diagnostic disable-next-line: missing-fields
          unchecked = {
            marker = "□",
            order = 1,
          },
          ---@diagnostic disable-next-line: missing-fields
          checked = {
            marker = "✔",
            order = 2,
          },
        },
        style = {}, -- override defaults
        enter_insert_after_new = true, -- Should enter INSERT mode after `:Checkmate create` (new todo)
        list_continuation = {
          enabled = true,
          split_line = true,
          keys = {
            ["<CR>"] = function()
              require("checkmate").create({
                position = "below",
                indent = false,
              })
            end,
            ["<S-CR>"] = function()
              require("checkmate").create({
                position = "below",
                indent = true,
              })
            end,
          },
        },
        smart_toggle = {
          enabled = true,
          include_cycle = false,
          check_down = "direct_children",
          uncheck_down = "none",
          check_up = "direct_children",
          uncheck_up = "direct_children",
        },
        show_todo_count = true,
        todo_count_position = "eol",
        todo_count_recursive = true,
        use_metadata_keymaps = true,
        metadata = {
          priority = {
            style = function(context)
              local value = context.value:lower()
              local group = value == "high" and "DiagnosticError"
                or value == "medium" and "DiagnosticWarn"
                or "DiagnosticInfo"
              local style = vim.api.nvim_get_hl(0, { name = group, link = false })
              style.bold = value == "high"
              return style
            end,
            get_value = function()
              return "medium" -- Default priority
            end,
            choices = function()
              return { "low", "medium", "high" }
            end,
            key = "<leader>tp",
            sort_order = 10,
            jump_to_on_insert = "value",
            select_on_insert = true,
          },
          started = {
            aliases = { "init" },
            style = { link = "DiagnosticInfo" },
            get_value = function()
              return tostring(os.date("%m/%d/%y %H:%M"))
            end,
            key = "<leader>ts",
            sort_order = 20,
          },
          done = {
            aliases = { "completed", "finished" },
            style = { link = "DiagnosticOk" },
            get_value = function()
              return tostring(os.date("%m/%d/%y %H:%M"))
            end,
            on_add = function(todo)
              require("checkmate").set_todo_state(todo, "checked")
              -- remove_metadata() 在事务内按光标定位；批量完成时沿用当前任务的 ID。
              local ctx = require("checkmate.transaction").current_context(todo.bufnr)
              ctx.add_op(require("checkmate.api").remove_metadata, {
                { id = todo._get_todo_item().id, meta_names = { "blocked" } },
              })
            end,
            on_remove = function(todo)
              require("checkmate").set_todo_state(todo, "unchecked")
            end,
            sort_order = 100,
          },
          blocked = {
            style = function()
              local style = vim.api.nvim_get_hl(0, { name = "DiagnosticError", link = false })
              style.underline = true
              style.bold = true
              return style
            end,
            get_value = function()
              return "By:"
            end,
            key = "<leader>tb",
            sort_order = 70,
          },
        },
        archive = {
          heading = {
            title = "Archive",
            level = 2, -- e.g. ##
          },
          parent_spacing = 0, -- no extra lines between archived todos
          newest_first = true,
        },
        linter = {
          enabled = true,
        },
      })
    end,
  },
}
