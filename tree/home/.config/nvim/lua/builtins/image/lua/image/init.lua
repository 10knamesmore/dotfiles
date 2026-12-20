local M = {}
local api = vim.api
local formats = { "png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "heic", "heif", "tif", "tiff", "icns", "ico" }

function M.supports_file(path)
  local ext = path:match("%.([%w]+)$")
  return ext ~= nil and vim.tbl_contains(formats, ext:lower())
end

local function siblings(path)
  local dir, name = vim.fs.dirname(path), vim.fs.basename(path)
  local names = { name }
  for file, kind in vim.fs.dir(dir) do
    if file ~= name and M.supports_file(file) and (kind == "file" or kind == "link") then
      names[#names + 1] = file
    end
  end
  table.sort(names, require("utils.path").natural_name_less)
  local sources, index = {}, 1
  for i, file in ipairs(names) do
    sources[i] = { path = vim.fs.joinpath(dir, file) }
    if file == name then
      index = i
    end
  end
  return sources, index
end

--- 在原文档上方打开图片组，关闭时保留原窗口的光标和滚动位置。
---@param sources ImageSource[]
---@param index integer
function M.open(sources, index)
  local buf = api.nvim_create_buf(false, true)
  vim.bo[buf].bufhidden = "wipe"
  local function layout()
    return { relative = "editor", row = 0, col = 0, width = vim.o.columns, height = vim.o.lines - vim.o.cmdheight }
  end
  local win = api.nvim_open_win(buf, true, vim.tbl_extend("force", layout(), { style = "minimal", border = "none" }))
  api.nvim_create_autocmd("VimResized", {
    buffer = buf,
    callback = function()
      api.nvim_win_set_config(win, layout())
    end,
  })
  require("image.viewer").attach(buf, sources, index)
end

function M.setup()
  local group = api.nvim_create_augroup("ImageViewer", { clear = true })
  local patterns = vim.tbl_map(function(ext)
    return "*." .. ext:gsub("%a", function(c)
      return "[" .. c .. c:upper() .. "]"
    end)
  end, formats)
  api.nvim_create_autocmd("BufReadCmd", {
    group = group,
    pattern = patterns,
    callback = function(ev)
      require("image.viewer").attach(ev.buf, siblings(api.nvim_buf_get_name(ev.buf)))
    end,
  })
  require("image.document").setup()
end

return M
