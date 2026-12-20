return {
  {
    "gbprod/yanky.nvim",
    -- Y、:yank 和其他插件的复制也需要 TextYankPost 监听器。
    event = "VeryLazy",
    opts = {
      highlight = { timer = 150 },
    },
    keys = {
      {
        "<leader>sy",
        function()
          require("telescope").extensions.yank_history.yank_history({ initial_mode = "normal" })
        end,
        mode = { "n", "v" },
        silent = true,
        desc = "Yank History",
      },
      { "y", "<Plug>(YankyYank)", mode = { "n", "x" }, desc = "Yank Text" },
      { "p", "<Plug>(YankyPutAfter)", mode = { "n", "x" }, desc = "Put Text After Cursor" },
      { "P", "<Plug>(YankyPutBefore)", mode = { "n", "x" }, desc = "Put Text Before Cursor" },
    },
  },
  {
    "10knamesmore/yank-more.nvim",
    event = "VeryLazy",
    ---@module "yank-more"
    ---@type BetterYankOptions
    opts = {
      highlight = {
        timer = 150,
      },
      diagnostic = {
        no_diag_action = "notify", -- "yank" 或 "notify"
      },
      mappings = {
        yank_filename = { key = "gy", mode = "n" },
        yank_filepath = { key = "gY", mode = "n" },
        yank_location = { key = "<leader>yl", mode = { "n", "x" } },
        yank_all = { key = "<leader>yy", mode = "n" },
        yank_filepath_and_content = {
          key = "<leader>yY",
          mode = "n",
          desc = "Yank Filepath + Content",
        },
      },
    },
  },
}
