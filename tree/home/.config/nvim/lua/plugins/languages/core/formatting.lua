local function format(opts)
  local conform = require("conform")
  if vim.fn.mode() ~= "\22" then
    return conform.format(opts)
  end

  -- 块选按整行处理。shfmt 的连续 diff 和 Prettier 的语法节点都可能跨出请求范围。
  local anchor, cursor = vim.fn.line("v"), vim.fn.line(".")
  local first, last = math.min(anchor, cursor), math.max(anchor, cursor)
  local buf = vim.api.nvim_get_current_buf()
  local original = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
  opts.range = { start = { first, 0 }, ["end"] = { last, #original[last] } }
  conform.format(opts)

  local formatted = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
  local delta = #formatted - #original
  local restore = {}
  local can_split = last + delta >= first - 1
  for row, line in ipairs(original) do
    if row < first or row > last then
      local result = formatted[row < first and row or row + delta]
      if line ~= result then
        -- 行数不变且仅调整空白时可以逐行还原。跨行重排无法安全拆开。
        if delta ~= 0 or line:gsub("%s", "") ~= result:gsub("%s", "") then
          can_split = false
          break
        end
        restore[#restore + 1] = row
      end
    end
  end
  if not can_split then
    vim.cmd.undojoin()
    vim.api.nvim_buf_set_lines(buf, 0, -1, false, original)
    vim.notify("格式化跨出块选行，已保留原文", vim.log.levels.WARN)
    return
  end
  for _, row in ipairs(restore) do
    vim.cmd.undojoin()
    vim.api.nvim_buf_set_lines(buf, row - 1, row, false, { original[row] })
  end
end

return {
  {
    "stevearc/conform.nvim",
    dependencies = { "mason.nvim" },
    lazy = true,
    cmd = "ConformInfo",
    keys = {
      {
        "<leader>cF",
        function()
          format({ formatters = { "injected" } })
        end,
        mode = { "n", "x" },
        desc = "Format Injected Langs",
      },
      {
        "=",
        function()
          local ok, err = pcall(format, {})
          if not ok then
            vim.notify(tostring(err), vim.log.levels.ERROR, { title = "Format" })
          end
          vim.cmd.write()
        end,
        mode = { "n", "x" },
        desc = "Format and Save File",
      },
    },
    ---@type conform.setupOpts
    opts = {
      default_format_opts = {
        timeout_ms = 3000,
        lsp_format = "fallback",
      },
      formatters_by_ft = {
        lua = { "stylua" },
        fish = { "fish_indent" },
        sh = { "shfmt" },
      },
      formatters = {
        injected = { options = { ignore_errors = true } },
        stylua = {
          -- CLI 参数会压过项目 stylua.toml:项目自带配置时必须让位(返回空),
          -- 只有无配置的散文件才用个人默认 2 空格。
          prepend_args = function(_self, ctx)
            if vim.fs.root(ctx.dirname, { "stylua.toml", ".stylua.toml" }) then
              return {}
            end
            return { "--indent-type", "Spaces", "--indent-width", "2" }
          end,
        },
      },
    },
  },
}
