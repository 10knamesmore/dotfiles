return {
  "nvim-treesitter/nvim-treesitter-context",
  event = { "BufReadPost", "BufWritePost", "BufNewFile" },
  ---@module "treesitter-context"
  ---@type TSContext.UserConfig
  opts = { enable = true, multiwindow = true, mode = "cursor", max_lines = 3 },
}
