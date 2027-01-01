return {
  { dir = vim.fn.stdpath("config") .. "/lua/builtins/completion-signature" },
  {
    dir = vim.fn.stdpath("config") .. "/lua/builtins/image",
    lazy = false,
    opts = {},
  },
  { dir = vim.fn.stdpath("config") .. "/lua/builtins/live-rename" },
  {
    dir = vim.fn.stdpath("config") .. "/lua/builtins/pi-bridge",
    name = "pi-bridge",
    main = "pi_bridge",
    lazy = false,
    opts = {},
  },
  {
    dir = vim.fn.stdpath("config") .. "/lua/builtins/window-translate",
    name = "window-translate",
    main = "window_translate",
    cmd = { "TranslateToggle", "TranslateMode" },
    keys = {
      {
        "<M-q>",
        function()
          require("window_translate").toggle()
        end,
        mode = { "n", "x", "i" },
        desc = "Toggle window translation",
      },
    },
    ---@type WindowTranslate.Options
    opts = {
      target_language = "中文",
      max_concurrent = 6, -- 每个源窗口的并发请求上限，可见块优先
      style = {
        progress = { text = "translating…" },
        highlights = {
          WindowTranslate = { fg = "#a6c9a5", italic = true },
        },
      },
    },
  },
}
