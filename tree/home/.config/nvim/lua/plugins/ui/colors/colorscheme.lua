local colorscheme = require("config.colorscheme")

return {
  {
    "folke/tokyonight.nvim",
    lazy = false,
    priority = 1000,
    opts = colorscheme.opts,
    config = function(_, opts)
      colorscheme.apply(opts)
    end,
  },
}
