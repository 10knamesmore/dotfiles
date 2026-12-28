local function rename()
  -- 预览替换实参时，行内参数提示会移到新名字的末尾。
  local filter = { bufnr = vim.api.nvim_get_current_buf() }
  if vim.lsp.inlay_hint.is_enabled(filter) then
    vim.lsp.inlay_hint.enable(false, filter)
    vim.api.nvim_create_autocmd("CmdlineLeave", {
      pattern = ":",
      once = true,
      callback = function()
        vim.lsp.inlay_hint.enable(true, filter)
      end,
    })
  end
  return ":IncRename " .. vim.fn.expand("<cword>")
end

return {
  -- Rename with cmdpreview
  desc = "Incremental LSP renaming based on Neovim's command-preview feature",
  {
    "smjonas/inc-rename.nvim",
    -- 首次进入命令行时就需要 IncRename 的 preview 回调。
    event = "LspAttach",
    ---@type inc_rename.UserConfig
    opts = {},
  },

  -- LSP Keymaps
  {
    "neovim/nvim-lspconfig",
    opts = {
      servers = {
        ["*"] = {
          keys = {
            {
              "<leader>cr",
              rename,
              expr = true,
              silent = false,
              desc = "Rename (inc-rename.nvim)",
              has = "rename",
            },
          },
        },
      },
    },
  },

  --- Noice integration
  {
    "folke/noice.nvim",
    optional = true,
    opts = {
      presets = { inc_rename = true },
    },
  },
}
