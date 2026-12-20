local api = vim.api
local kitty = require("image.kitty")
local ns = api.nvim_create_namespace("ImagePreview")
local Preview = {}
Preview.__index = Preview

--- 每个预览缓冲区持有一张图。首页提供实际的空行，文件预览只有一行，余下用虚拟行。
function Preview.new(buf, path)
  local self = setmetatable({ buf = buf }, Preview)
  self.cleanup = api.nvim_create_autocmd("BufUnload", {
    buffer = buf,
    callback = function()
      self:close()
    end,
  })
  kitty.when_supported(function(ok)
    if not ok or self.closed then
      return
    end
    self.cancel = require("image.convert").load({ path = path }, 0, function(picture)
      self.cancel = nil
      if picture then
        self.id = kitty.upload(picture.png)
        self.width, self.height = picture.width, picture.height
        self:draw()
      end
    end)
  end)
  return self
end

function Preview:close()
  if self.closed then
    return
  end
  self.closed = true
  api.nvim_del_autocmd(self.cleanup)
  if self.cancel then
    self.cancel()
  end
  if self.id then
    api.nvim_buf_clear_namespace(self.buf, ns, 0, -1)
    kitty.free(self.id)
  end
end

function Preview:update(box)
  self.box = box
  self:draw()
end

function Preview:draw()
  local box = self.box
  if self.closed or not self.id or not box then
    return
  end
  local cols, rows = kitty.fit(self.width, self.height, box.width, box.height, true)
  if self.cols ~= cols or self.rows ~= rows then
    self.lines = kitty.grid(self.id, cols, rows)
    self.cols, self.rows = cols, rows
  end
  local left = math.floor((box.width - cols) / 2)
  api.nvim_buf_clear_namespace(self.buf, ns, 0, -1)
  if box.row then
    local top = box.row + math.floor((box.height - rows) / 2)
    for i, line in ipairs(self.lines) do
      api.nvim_buf_set_extmark(self.buf, ns, top + i - 1, 0, {
        virt_text = { line },
        virt_text_win_col = box.col + left,
      })
    end
  else
    local padding = { (" "):rep(left) }
    local virtual = {}
    for i = 2, #self.lines do
      virtual[#virtual + 1] = { padding, self.lines[i] }
    end
    api.nvim_buf_set_extmark(self.buf, ns, 0, 0, {
      virt_text = { self.lines[1] },
      virt_text_win_col = left,
      virt_lines = virtual,
    })
  end
end

return Preview
