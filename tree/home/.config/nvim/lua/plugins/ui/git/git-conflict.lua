return {
  "akinsho/git-conflict.nvim",
  version = "*",
  event = "BufReadPre",
  ---@module "git-conflict"
  ---@type GitConflictUserConfig
  ---@diagnostic disable-next-line: missing-fields
  opts = {
    default_mappings = false,
    disable_diagnostics = false,
    highlights = {
      incoming = "DiffAdd",
      current = "DiffText",
    },
  },
  config = function(_, opts)
    require("git-conflict").setup(opts)
    -- 仓库变化由 Gitsigns 的 gitdir watcher 通知。
    local group = "GitConflictCommands"
    vim.api.nvim_clear_autocmds({
      group = group,
      event = { "VimEnter", "BufRead", "SessionLoadPost", "DirChanged" },
    })
    vim.api.nvim_create_autocmd("User", {
      group = group,
      pattern = { "GitConflictDetected", "GitConflictResolved" },
      callback = function(args)
        local filter = { bufnr = args.buf }
        local b = vim.b[args.buf]
        if args.match == "GitConflictDetected" then
          if vim.diagnostic.is_enabled(filter) then
            b.git_conflict_restore_diagnostics = true
            vim.diagnostic.enable(false, filter)
          end
        elseif b.git_conflict_restore_diagnostics then
          b.git_conflict_restore_diagnostics = nil
          vim.diagnostic.enable(true, filter)
        end
      end,
    })
  end,
  keys = {
    -- { "<leader>gco", "<cmd>GitConflictChooseOurs<cr>", desc = "Conflict Choose Ours" },
    -- { "<leader>gct", "<cmd>GitConflictChooseTheirs<cr>", desc = "Conflict Choose Theirs" },
    -- { "<leader>gcb", "<cmd>GitConflictChooseBoth<cr>", desc = "Conflict Choose Both" },
    -- { "<leader>gc0", "<cmd>GitConflictChooseNone<cr>", desc = "Conflict Choose None" },
    { "[x", "<cmd>GitConflictPrevConflict<cr>", desc = "Conflict Prev" },
    { "]x", "<cmd>GitConflictNextConflict<cr>", desc = "Conflict Next" },
  },
}
