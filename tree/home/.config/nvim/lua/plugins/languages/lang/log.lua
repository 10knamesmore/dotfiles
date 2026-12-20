return {
  "fei6409/log-highlight.nvim",
  ft = "log",
  init = function()
    -- 让 .log.json 等具有明确文件类型的日志优先匹配原生规则。
    vim.filetype.add({
      pattern = {
        [".*%.log"] = { "log", { priority = -1 } },
        [".*%.log%..+"] = { "log", { priority = -1 } },
      },
    })
  end,
  opts = {
    extension = {},
    keyword = {
      error = { "ERROR", "FATAL", "PANIC", "Error" },
      warning = { "WARN", "WARNING", "CAUTION" },
      info = { "INFO", "NOTE", "IMPORTANT" },
      debug = { "DEBUG", "TRACE", "VERBOSE" },
      pass = { "PASS", "SUCCESS", "OK" },
    },
  },
}
