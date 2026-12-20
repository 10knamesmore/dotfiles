-- Linting 核心插件
-- 提供代码检查功能

return {
  -- nvim-lint - 异步调用语言特定的 linter
  {
    "mfussenegger/nvim-lint",
    event = { "BufReadPost", "BufNewFile", "BufWritePre" },
    opts = {
      events = { "BufWritePost", "BufReadPost", "InsertLeave" },
      linters_by_ft = {
        fish = { "fish" },
        sh = { "shellcheck" },
        bash = { "shellcheck" },
      },
      linters = {
        shellcheck = {
          args = {
            "--format",
            "json1",
            function()
              -- 未保存时检查 stdin；有同步的磁盘文件时传路径，让 SCRIPTDIR 正常解析。
              local path = vim.api.nvim_buf_get_name(0)
              return not vim.bo.modified and vim.fn.filereadable(path) == 1 and path or "-"
            end,
          },
        },
      },
    },
    config = function(_, opts)
      local lint = require("lint")
      for name, linter in pairs(opts.linters) do
        if type(linter) == "table" and type(lint.linters[name]) == "table" then
          lint.linters[name] = vim.tbl_deep_extend("force", lint.linters[name], linter)
        else
          lint.linters[name] = linter
        end
      end
      lint.linters_by_ft = opts.linters_by_ft

      local pending = {}
      vim.api.nvim_create_autocmd(opts.events, {
        group = vim.api.nvim_create_augroup("nvim-lint", { clear = true }),
        callback = function(event)
          local buf = event.buf
          if not lint.linters_by_ft[vim.bo[buf].filetype] then
            return
          end
          if pending[buf] then
            pending[buf]:close()
          end
          local timer
          timer = vim.defer_fn(function()
            if pending[buf] ~= timer then
              return
            end
            pending[buf] = nil
            if vim.api.nvim_buf_is_loaded(buf) then
              vim.api.nvim_buf_call(buf, function()
                lint.try_lint()
              end)
            end
          end, 100)
          pending[buf] = timer
        end,
      })
    end,
  },
}
