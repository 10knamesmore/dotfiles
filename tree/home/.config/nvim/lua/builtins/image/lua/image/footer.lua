local api = vim.api
local M = {}

local controls = {
  { "Prev", "<", "[i" },
  { "Next", ">", "]i" },
  { "Fit", "Fit", "f" },
  { "1:1", "1:1", "1" },
  { "Rotate", "Rot", "r" },
  { "Save", "Save", "s" },
  { "-", "-", "-" },
  { "+", "+", "+" },
  { "Close", "X", "q" },
}

local function buttons(width, multiple)
  local labels, keys = {}, {}
  for i = multiple and 1 or 3, #controls do
    local label, _, key = unpack(controls[i])
    labels[#labels + 1] = "[" .. label .. "]"
    keys[#keys + 1] = key
  end
  local full = #table.concat(labels, " ")
  if width < full then
    for i in ipairs(labels) do
      labels[i] = controls[multiple and i or i + 2][2]
    end
  end
  if #table.concat(labels, " ") > width then
    for i, label in ipairs(labels) do
      labels[i] = label:sub(1, 1)
    end
  end
  local gap = width < #labels * 2 - 1 and "" or " "
  local hits, col = {}, 0
  for i, label in ipairs(labels) do
    for x = col, col + #label - 1 do
      hits[x] = keys[i]
    end
    col = col + #label + #gap
  end
  return table.concat(labels, gap), hits, full
end

local function status(viewer, viewport)
  local source = viewer.sources[viewer.index]
  local page = #viewer.sources > 1 and ("%d/%d "):format(viewer.index, #viewer.sources) or ""
  local name = source.name or vim.fs.basename(source.path)
  local parts = {}
  if viewport then
    local z = viewport.zoom
    parts[1] = z == "native" and "1:1" or z == 1 and "Fit" or ("%.3g× fit"):format(z)
    if viewer.angle ~= 0 then
      parts[#parts + 1] = viewer.angle .. "°"
    end
    parts[#parts + 1] = ("%d×%d"):format(viewport.width, viewport.height)
  else
    parts[1] = viewer.error or "Loading…"
  end
  local message = viewer.saves[viewer.index]
  if message then
    table.insert(parts, 1, message)
  end
  parts[#parts + 1] = name
  return page .. table.concat(parts, " · "):gsub("%c", " ")
end

-- 每个窗口在唯一一行正文下绘制自己的虚拟行，分屏之间不共享行数或点击区域。
function M.draw(viewer, view)
  local width, height = view.width, view.height
  local label, hits, full = buttons(width, #viewer.sources > 1)
  local separate = height > 2 and width < full + 56
  local rows = math.max(1, height - (separate and 2 or 1))
  view.hits = height > 1 and hits or {}
  local text = status(viewer, view.viewport)
  local hint = " · wheel to zoom · drag to pan"
  local available = separate and width or width - #label - 2
  if api.nvim_strwidth(text .. hint) <= available then
    text = text .. hint
  end
  local detail = { text, viewer.error and "ErrorMsg" or "Comment" }
  local lines = {}
  for i = 1, rows - 1 do
    lines[i] = {}
  end
  if separate then
    lines[#lines + 1] = { detail }
  end
  if height > 1 then
    local bar = { { label, "Special" } }
    if not separate then
      bar[2], bar[3] = { "  " }, detail
    end
    lines[#lines + 1] = bar
  end
  api.nvim_buf_set_extmark(viewer.buf, view.ns, 0, 0, {
    id = 1,
    virt_lines = lines,
    virt_text = height == 1 and not view.viewport and { detail } or nil,
    virt_text_pos = "overlay",
  })
  return rows
end

return M
