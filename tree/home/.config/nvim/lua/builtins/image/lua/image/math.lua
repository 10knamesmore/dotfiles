local M = {}
local cache = {}

local function expression(text)
  text = vim.trim(text)
  return vim.trim(
    text:match("^%$%$(.-)%$%$$")
      or text:match("^%$(.-)%$$")
      or text:match("^\\%[(.-)\\%]$")
      or text:match("^\\%((.-)\\%)$")
      or text
  )
end

--- 只排版文档中的数学表达式。解析或编译失败时由调用方保留源码。
---@param lang "latex"|"typst"
---@param text string
---@param callback fun(picture?: ImagePicture, error?: string)
---@return fun() cancel
function M.render(lang, text, callback)
  local fg = vim.api.nvim_get_hl(0, { name = "Normal", link = false }).fg
    or (vim.o.background == "light" and 0x202020 or 0xeeeeee)
  local formula = expression(text)
  local key = table.concat({ lang, fg, formula }, ":")
  local cancelled, job

  local function run(cmd, stdin, next_step)
    local function on_exit(out)
      if cancelled then
        return
      end
      if out.code ~= 0 then
        return callback(nil, out.stderr)
      end
      next_step(out.stdout)
    end
    local ok, proc = pcall(vim.system, cmd, { stdin = stdin, timeout = 10000 }, vim.schedule_wrap(on_exit))
    if not ok then
      return callback(nil, tostring(proc))
    end
    job = proc
  end

  local function compile(body)
    -- 禁止离开数学模式或嵌入 Typst 代码，打开文档时不执行文件读写和包导入。
    if body == "" or body:find("[#$]") then
      return callback(nil, "仅支持数学表达式")
    end
    local source = ([[
#set page(width: auto, height: auto, margin: 1pt, fill: none)
#set text(fill: rgb("#%06x"), size: 12pt)
$ %s $
]]):format(fg, body)
    run({ "typst", "compile", "--format", "png", "--ppi", "192", "-", "-" }, source, function(png)
      local picture, err = require("image.convert").picture(png)
      if picture then
        cache[#cache + 1] = { key = key, picture = picture }
        if #cache > 64 then
          table.remove(cache, 1)
        end
      end
      callback(picture, err)
    end)
  end

  vim.schedule(function()
    if cancelled then
      return
    end
    for _, item in ipairs(cache) do
      if item.key == key then
        return callback(item.picture)
      end
    end
    if lang == "typst" then
      return compile(formula)
    end
    run(
      { "pandoc", "--sandbox", "-f", "markdown+tex_math_dollars", "-t", "typst", "--wrap=none" },
      "$$" .. formula .. "$$",
      function(output)
        local math_text = vim.trim(output):match("^%$(.-)%$$")
        if not math_text then
          return callback(nil, "Pandoc 无法转换此公式")
        end
        compile(vim.trim(math_text))
      end
    )
  end)
  return function()
    cancelled = true
    if job and not job:is_closing() then
      job:kill(15)
    end
  end
end

return M
