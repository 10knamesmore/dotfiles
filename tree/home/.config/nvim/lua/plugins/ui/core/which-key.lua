local pi_icon = "󰏿"

return {
  "folke/which-key.nvim",
  event = "VeryLazy",
  opts_extend = { "spec" },
  ---@type wk.Opts
  opts = {
    preset = "helix",
    -- mini.files 在设置 filetype 前就创建 nofile buffer，此时挂上 g trigger 会吞掉 gY。
    disable = {
      ft = { "minifiles", "minifiles-help" },
      bt = { "nofile" },
    },
    spec = {
      {
        mode = { "n", "x" },
        { "<leader>a", group = "Pi", icon = pi_icon },
        { "<leader>ag", group = "Git Diff", mode = "n", icon = pi_icon },
        { "<leader>c", group = "code" },
        { "<leader>d", group = "debug" },
        { "<leader>f", group = "file/find" },
        { "<leader>g", group = "git" },
        { "<leader>r", group = "rest" },
        { "<leader>s", group = "search" },
        { "<leader>t", group = "tabs/todo", icon = "" },
        { "<leader>u", group = "ui" },
        { "<leader>x", group = "diagnostics/quickfix" },
        { "<leader>y", group = "yank", icon = "" },
        { "[", group = "prev" },
        { "]", group = "next" },
        { "g", group = "goto" },
        { "z", group = "fold" },
        {
          "<leader>w",
          group = "windows",
          proxy = "<c-w>",
          expand = function()
            return require("which-key.extras").expand.win()
          end,
        },
        { "gx", desc = "Open url" },
      },
    },
  },
  config = function(_, opts)
    -- which-key 先按子项描述匹配图标，最后才继承分组图标。
    for _, mode in ipairs({ "n", "x" }) do
      for _, mapping in ipairs(vim.api.nvim_get_keymap(mode)) do
        if vim.startswith(mapping.lhs, vim.g.mapleader .. "a") then
          table.insert(opts.spec, { mapping.lhs, mode = mode, icon = pi_icon })
        end
      end
    end
    require("which-key").setup(opts)
  end,
  keys = {
    {
      "<leader>?",
      function()
        require("which-key").show({ global = false })
      end,
      desc = "Buffer Keymaps (which-key)",
    },
    {
      "<c-w><space>",
      function()
        require("which-key").show({ keys = "<c-w>", loop = true })
      end,
      desc = "Window Hydra Mode (which-key)",
    },
  },
}
