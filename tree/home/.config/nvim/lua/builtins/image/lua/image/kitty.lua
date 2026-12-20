local api = vim.api
local placeholder = require("image.placeholder")
local M = {}
local group = api.nvim_create_augroup("ImageTerminal", { clear = true })

-- 每个终端会话只探测一次。用一个真实的 RGB 像素查询，Rex 会拒绝空数据。
local waiting
local function detected(ok)
  M.supported = ok
  local callbacks = waiting
  waiting = nil
  for _, callback in ipairs(callbacks) do
    vim.schedule(function()
      callback(ok)
    end)
  end
end

function M.when_supported(callback)
  if M.supported ~= nil then
    vim.schedule(function()
      callback(M.supported)
    end)
  elseif waiting then
    table.insert(waiting, callback)
  else
    waiting = { callback }
    vim.schedule(function()
      local tty = vim.iter(api.nvim_list_uis()):any(function(ui)
        return ui.stdout_tty
      end)
      if not tty or vim.env.TERM_PROGRAM == "Apple_Terminal" then
        return detected(false)
      end
      local id = vim.fn.getpid()
      vim.tty.request(("\27_Ga=q,i=%d,t=d,f=24,s=1,v=1;AAAA\27\\"):format(id), {
        timeout = 1000,
        on_timeout = function()
          detected(false)
        end,
      }, function(reply)
        if tonumber(reply:match("^\27_G[^;]*i=(%d+)")) == id then
          detected(reply:match(";OK$") ~= nil)
          return true
        end
      end)
    end)
  end
end

-- TIOCGWINSZ 的后两个字段是整个终端的像素尺寸。字符格比例决定图片纵横比。
local ffi = require("ffi")
ffi.cdef("int ioctl(int, unsigned long, ...);")
local tiocgwinsz = jit.os == "OSX" and 0x40087468 or 0x5413
local winsize = ffi.new("unsigned short[4]")

function M.cell()
  if ffi.C.ioctl(1, tiocgwinsz, winsize) == 0 and winsize[2] > 0 and winsize[3] > 0 then
    return math.floor(winsize[2] / winsize[1] + 0.5), math.floor(winsize[3] / winsize[0] + 0.5)
  end
  return 9, 18
end

-- 占位符以前景色编码图片 ID，限制在 24 位内。回收 ID 也让高亮组数量只随并发图片数增长。
local next_id = (vim.fn.getpid() % 4095 + 1) * 4096
local active, recycled = {}, {}

local function transmit(id, png)
  -- 直接发送 PNG，终端与 Neovim 可以位于不同主机。每个载荷最多 4096 字节。
  local data = vim.base64.encode(png)
  local header = ("a=t,t=d,f=100,i=%d,"):format(id)
  for pos = 1, #data, 4096 do
    local more = pos + 4096 <= #data and "1" or "0"
    api.nvim_ui_send("\27_G" .. header .. "q=2,m=" .. more .. ";" .. data:sub(pos, pos + 4095) .. "\27\\")
    header = ""
  end
end

function M.upload(png)
  local id = table.remove(recycled)
  if not id then
    next_id = next_id + 1
    id = next_id
  end
  active[id] = { png = png, placements = {} }
  transmit(id, png)
  return id
end

-- q=1 只接收错误。Rex 改变终端尺寸后可能已丢弃图片，但 Neovim 仍持有原 ID。
local function place(id, placement, request)
  local image = active[id]
  image.check = nil
  image.placements[placement] = request
  api.nvim_ui_send(request)
end

--- row、col 是从 1 开始的屏幕坐标。同一 placement 可重复定位和裁剪，无需重传图片。
function M.place(id, placement, row, col, opts)
  local parts = { ("a=p,i=%d,p=%d,C=1,q=1"):format(id, placement) }
  for key, value in pairs(opts) do
    parts[#parts + 1] = key .. "=" .. value
  end
  place(id, placement, ("\0277\27[%d;%dH\27_G%s\27\\\0278"):format(row, col, table.concat(parts, ",")))
end

function M.hide(id, placement)
  active[id].placements[placement] = nil
  api.nvim_ui_send(("\27_Ga=d,d=i,i=%d,p=%d,q=2\27\\"):format(id, placement))
end

function M.free(id)
  if active[id] then
    api.nvim_ui_send(("\27_Ga=d,d=I,i=%d,q=2\27\\"):format(id))
    active[id] = nil
    recycled[#recycled + 1] = id
  end
end

local function replay(image, retry)
  for _, request in pairs(image.placements) do
    -- 补传只试一次，避免图片本身无法解码时循环上传。
    api.nvim_ui_send(retry and request:gsub("q=1", "q=2") or request)
  end
end

api.nvim_create_autocmd("TermResponse", {
  group = group,
  callback = function(ev)
    local id = tonumber(ev.data.sequence:match("^\27_G[^;]*i=(%d+)[^;]*;ENOENT"))
    local image = active[id]
    if not image then
      return
    end
    -- 拖动分隔线时合并连续的缺图回复，按最后一次缩放、平移和分屏位置重绘。
    if image.pending then
      image.pending:close()
    end
    image.pending = vim.defer_fn(function()
      image.pending = nil
      if active[id] == image and next(image.placements) then
        transmit(id, image.png)
        replay(image, true)
      end
    end, 80)
  end,
})

-- 分屏和内联预览的尺寸可能没变。等布局更新后，只检查这一轮没重新放置的图片。
api.nvim_create_autocmd({ "VimResized", "FocusGained" }, {
  group = group,
  callback = function()
    if not next(active) then
      return
    end
    for _, image in pairs(active) do
      image.check = true
    end
    vim.defer_fn(function()
      for _, image in pairs(active) do
        if image.check then
          image.check = nil
          replay(image, false)
        end
      end
    end, 20)
  end,
})

function M.fit(width, height, columns, rows, upscale)
  local cw, ch = M.cell()
  columns, rows = math.min(columns, placeholder.max_dimension), math.min(rows, placeholder.max_dimension)
  local scale = math.min(columns * cw / width, rows * ch / height, upscale and math.huge or 1)
  return math.max(1, math.floor(width * scale / cw + 0.5)), math.max(1, math.floor(height * scale / ch + 0.5))
end

local function highlight(id)
  local name = "ImageGrid" .. id
  api.nvim_set_hl(0, name, { fg = id, nocombine = true })
  return name
end

--- 返回每行一个可用于 virt_text 的 {text, hl_group}。
function M.grid(id, columns, rows)
  local hl = highlight(id)
  active[id].grid = true
  place(id, 1, ("\27_Ga=p,i=%d,p=1,U=1,c=%d,r=%d,C=1,q=1\27\\"):format(id, columns, rows))
  local lines = {}
  for row = 1, rows do
    lines[row] = { placeholder.row(row, columns), hl }
  end
  return lines
end

api.nvim_create_autocmd("ColorScheme", {
  group = group,
  callback = function()
    for id, image in pairs(active) do
      if image.grid then
        highlight(id)
      end
    end
  end,
})
api.nvim_create_autocmd("VimLeavePre", {
  group = group,
  callback = function()
    for id in pairs(active) do
      M.free(id)
    end
  end,
})

return M
