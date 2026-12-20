-- 状态栏显示项目根目录名。
local function dirname()
  return vim.fs.basename(utils.path.get_root())
end

return {
  "nvim-lualine/lualine.nvim",
  event = { "BufReadPost", "BufWritePost", "BufNewFile", "User PiConnectionChanged" },
  init = function()
    vim.g.lualine_laststatus = vim.o.laststatus
    if vim.fn.argc(-1) > 0 then
      -- set an empty statusline till lualine loads
      vim.o.statusline = " "
    else
      -- hide the statusline on the starter page
      vim.o.laststatus = 0
    end
  end,
  opts = function(_, opts)
    return vim.tbl_deep_extend("force", opts, {
      options = {
        theme = require("config.disco.lualine").theme,
        globalstatus = vim.g.lualine_laststatus == 3,
        section_separators = { left = "", right = "" },
        component_separators = { left = "", right = "" },
      },

      sections = {
        lualine_a = { { "mode" } },

        lualine_b = {
          {
            function()
              return "󱉭 " .. dirname()
            end,
            color = function()
              return { fg = Snacks.util.color("Directory") }
            end,
          },

          {
            "branch",
            color = function()
              return { fg = Snacks.util.color("Identifier") }
            end,
          },
        },

        lualine_c = {
          { utils.lualine.pretty_path(), separator = "" },

          { "filetype", icon_only = true, padding = { left = 0, right = 0 } },

          {
            "diagnostics",

            symbols = {
              error = " ",
              warn = " ",
              hint = " ",
              info = " ",
            },
          },
        },

        lualine_x = {
          {
            function()
              return require("pi_bridge").statusline()
            end,
            color = { fg = "#b4befe" },
          },

          {
            "searchcount",
            color = function()
              return { fg = Snacks.util.color("Special") }
            end,
          },
          -- 当前命令提示
          {
            function()
              return require("noice").api.status.command.get()
            end,
            cond = function()
              return package.loaded["noice"] and require("noice").api.status.command.has()
            end,
            color = function()
              return { fg = Snacks.util.color("Statement") }
            end,
          },

          {
            "diff",
            symbols = {
              added = " ",
              modified = " ",
              removed = " ",
            },
            -- 使用 gitsigns 插件提供的缓存 diff 数据源
            source = function()
              local gitsigns = vim.b.gitsigns_status_dict
              if gitsigns then
                return {
                  added = gitsigns.added,
                  modified = gitsigns.changed,
                  removed = gitsigns.removed,
                }
              end
            end,
          },
        },

        lualine_y = {
          {
            "encoding",
            separator = "",
            padding = { left = 1, right = 1 },
            color = function()
              return { fg = Snacks.util.color("Type"), gui = "italic,bold" }
            end,
          },
          {
            "filesize",
            color = function()
              return { fg = Snacks.util.color("Keyword"), gui = "italic,bold" }
            end,
          },
        },

        lualine_z = {
          {
            "selectioncount",
            separator = " ",
            padding = { left = 1, right = 1 },
            color = { gui = "bold" },
          },
          {
            "progress",
            separator = " ",
            padding = { left = 0, right = 1 },
            color = { gui = "italic,bold" },
          },
          {
            "location",
            padding = { left = 0, right = 0 },
            color = { gui = "italic,bold" },
          },
        },
      },
      extensions = { "trouble", "mason", "lazy", "fzf" },
    })
  end,
  config = function(_, opts)
    vim.o.laststatus = vim.g.lualine_laststatus
    require("lualine").setup(opts)
  end,
}
