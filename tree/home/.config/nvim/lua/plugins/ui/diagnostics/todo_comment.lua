return {
  "folke/todo-comments.nvim",
  -- 打开文件时就显示 TODO 标记和高亮。
  event = { "BufReadPost", "BufNewFile" },
  cmd = { "TodoTelescope", "TodoQuickFix", "TodoLocList", "TodoTrouble" },
  -- :TodoTelescope 按需加载 Telescope。
  dependencies = { "nvim-lua/plenary.nvim" },
  opts = {},
  keys = function()
    return {
      {
        "]t",
        function()
          require("todo-comments").jump_next()
        end,
        desc = "Next Todo Comment",
      },
      {
        "[t",
        function()
          require("todo-comments").jump_prev()
        end,
        desc = "Previous Todo Comment",
      },
      { "<leader>st", "<cmd>TodoTelescope<cr>", desc = "Todo" },
      { "<leader>sT", "<cmd>TodoTelescope keywords=TODO,FIX,FIXME<cr>", desc = "Todo/Fix/Fixme" },
    }
  end,
}
