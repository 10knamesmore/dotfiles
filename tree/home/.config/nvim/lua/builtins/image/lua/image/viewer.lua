local api, uv = vim.api, vim.uv
local kitty = require("image.kitty")
local Viewport = require("image.viewport")
local footer = require("image.footer")
local M = {}

local viewers = {}
local active = {}
local unused_namespaces = {}
local options = {
  number = false,
  relativenumber = false,
  signcolumn = "no",
  foldcolumn = "0",
  statuscolumn = "",
  colorcolumn = "",
  cursorline = false,
  cursorcolumn = false,
  wrap = false,
  list = false,
  spell = false,
  fillchars = "eob: ",
  scrolloff = 0,
  winbar = "",
}

local function place(viewer, view)
  local row, col, opts = view.viewport:layout(view.width, view.rows, view.cw, view.ch)
  if not view.covered then
    kitty.place(viewer.id, view.win, view.row + row, view.col + col, opts)
  end
end

local function draw(viewer, view)
  if viewer.id and not view.viewport then
    view.viewport = Viewport.new(viewer.width, viewer.height)
  end
  view.rows = footer.draw(viewer, view)
  if view.viewport then
    place(viewer, view)
  end
end

local function redraw(viewer)
  for _, view in pairs(viewer.views) do
    draw(viewer, view)
  end
end

local function release(viewer)
  if viewer.cancel then
    viewer.cancel()
    viewer.cancel = nil
  end
  if viewer.id then
    kitty.free(viewer.id)
    viewer.id = nil
  end
  for _, view in pairs(viewer.views) do
    view.viewport, view.drag = nil, nil
  end
  viewer.error = nil
end

local function load(viewer)
  if viewer.supported == nil then
    return
  end
  if not viewer.supported then
    viewer.error = "Terminal does not support Kitty graphics"
    return
  end
  local cancel
  cancel = require("image.convert").load(viewer.sources[viewer.index], viewer.angle, function(picture, err)
    if viewer.cancel ~= cancel then
      return
    end
    viewer.cancel = nil
    if picture then
      viewer.id = kitty.upload(picture.png)
      viewer.width, viewer.height = picture.width, picture.height
    else
      viewer.error = err
    end
    redraw(viewer)
  end)
  viewer.cancel = cancel
end

local function reload(viewer)
  release(viewer)
  load(viewer)
  redraw(viewer)
end

-- 终端的直接放置不参与 Neovim 浮窗合成。遮挡期间只撤下这一处放置，保留缩放和裁剪。
local function covered(win, floats)
  if #floats == 0 then
    return false
  end
  local base = api.nvim_win_get_config(win)
  local row, col = unpack(api.nvim_win_get_position(win))
  for _, other in ipairs(floats) do
    local config = other.config
    if other.win ~= win and config.zindex >= (base.zindex or 0) then
      local y, x = unpack(api.nvim_win_get_position(other.win))
      local border = config.border and 2 or 0
      if
        row < y + config.height + border
        and y < row + base.height
        and col < x + config.width + border
        and x < col + base.width
      then
        return true
      end
    end
  end
  return false
end

local function show(viewer, win, floats)
  local view = viewer.views[win]
  if not view then
    local wo = vim.wo[win][0]
    for name, value in pairs(options) do
      wo[name] = value
    end
    local ns = table.remove(unused_namespaces) or api.nvim_create_namespace("")
    api.nvim__ns_set(ns, { wins = { win } })
    view = { win = win, ns = ns }
    viewer.views[win] = view
  end
  -- screenpos 包含浮窗边框、winbar 和正文左侧各列的偏移。
  local pos = vim.fn.screenpos(win, 1, 1)
  local width, height = api.nvim_win_get_width(win), api.nvim_win_get_height(win)
  local cw, ch = kitty.cell()
  local occluded = covered(win, floats)
  if
    view.width ~= width
    or view.height ~= height
    or view.covered ~= occluded
    or view.row ~= pos.row
    or view.col ~= pos.col
    or view.cw ~= cw
    or view.ch ~= ch
  then
    if occluded and not view.covered and viewer.id then
      kitty.hide(viewer.id, win)
    end
    view.covered = occluded
    view.width, view.height = width, height
    view.row, view.col, view.cw, view.ch = pos.row, pos.col, cw, ch
    draw(viewer, view)
  end
end

local function hide(viewer, win)
  local view = viewer.views[win]
  if viewer.id then
    kitty.hide(viewer.id, win)
  end
  api.nvim_buf_clear_namespace(viewer.buf, view.ns, 0, -1)
  table.insert(unused_namespaces, view.ns)
  viewer.views[win] = nil
end

local function detach(viewer)
  release(viewer)
  for win in pairs(viewer.views) do
    hide(viewer, win)
  end
  active[viewer], viewers[viewer.buf] = nil, nil
end

local pending = false
local function refresh()
  pending = false
  local visible, floats = {}, {}
  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    local viewer = viewers[api.nvim_win_get_buf(win)]
    local config = api.nvim_win_get_config(win)
    if not config.hide and config.zindex then
      floats[#floats + 1] = { win = win, config = config }
    end
    if viewer and not config.hide and config.height > 0 and config.width > 0 then
      visible[win] = viewer
    end
  end
  for viewer in pairs(active) do
    for win in pairs(viewer.views) do
      if visible[win] ~= viewer then
        hide(viewer, win)
      end
    end
    if not next(viewer.views) then
      release(viewer)
      active[viewer] = nil
    end
  end
  for win, viewer in pairs(visible) do
    if not active[viewer] then
      active[viewer] = true
      load(viewer)
    end
    show(viewer, win, floats)
  end
end

local function schedule()
  if not pending then
    pending = true
    vim.schedule(refresh)
  end
end

-- 浮窗的移动和 hide 切换不一定触发 WinScrolled。等屏幕布局确定后再更新终端。
api.nvim_set_decoration_provider(api.nvim_create_namespace("image.viewer"), {
  on_win = function(_, _, buf)
    if viewers[buf] then
      schedule()
    end
    return false
  end,
  on_end = function()
    if next(active) then
      schedule()
    end
  end,
})

local function save(viewer)
  local index = viewer.index
  if viewer.saves[index] == "Saving…" then
    return
  end
  local source = viewer.sources[index]
  local directory = vim.fs.joinpath(uv.os_homedir(), "Downloads")
  local ext = source.path and vim.fs.ext(source.path) or "png"
  local name = "nvim-" .. vim.text.hexencode(uv.random(6)) .. "." .. ext
  local path = vim.fs.joinpath(directory, name)
  local done = vim.schedule_wrap(function(err)
    viewer.saves[index] = err and ("Save failed: " .. err) or ("Saved ~/Downloads/" .. name)
    if index == viewer.index then
      redraw(viewer)
    end
  end)
  viewer.saves[index] = "Saving…"
  redraw(viewer)
  local ok, err = pcall(vim.fs.mkdir, directory, { parents = true })
  if not ok then
    done(err)
  elseif source.path then
    uv.fs_copyfile(source.path, path, { excl = true }, done)
  else
    uv.fs_open(path, "wx", 420, function(open_err, fd)
      if open_err then
        return done(open_err)
      end
      uv.fs_write(fd, source.png, 0, function(write_err, size)
        uv.fs_close(fd)
        if size ~= #source.png then
          uv.fs_unlink(path)
          return done(write_err or "Incomplete PNG")
        end
        done()
      end)
    end)
  end
end

local function close(viewer)
  if viewer.temporary then
    api.nvim_win_close(0, false)
    if viewer.origin and api.nvim_win_is_valid(viewer.origin) then
      api.nvim_set_current_win(viewer.origin)
    end
  elseif vim.fn.bufnr("#") > 0 and vim.fn.bufnr("#") ~= viewer.buf then
    vim.cmd.buffer("#")
  elseif vim.fn.winnr("$") > 1 then
    vim.cmd.close()
  else
    vim.cmd.enew()
  end
end

local function navigate(viewer, delta)
  if #viewer.sources == 1 then
    return
  end
  local index = (viewer.index + delta - 1) % #viewer.sources + 1
  if not viewer.temporary then
    vim.cmd.edit({ args = { viewer.sources[index].path }, mods = { keepalt = true }, magic = { file = false } })
    return
  end
  viewer.index, viewer.angle = index, 0
  reload(viewer)
end

local pan = { h = { -1, 0 }, j = { 0, 1 }, k = { 0, -1 }, l = { 1, 0 } }
local function action(viewer, view, key, x, y)
  if key == "q" then
    return close(viewer)
  elseif key == "[i" or key == "]i" then
    return navigate(viewer, key == "[i" and -1 or 1)
  elseif key == "r" or key == "R" then
    viewer.angle = (viewer.angle + (key == "r" and 90 or -90)) % 360
    return reload(viewer)
  elseif key == "s" then
    return save(viewer)
  end
  local v = view.viewport
  if not v then
    return
  end
  if pan[key] then
    v:pan(unpack(pan[key]))
    return place(viewer, view)
  elseif key == "f" or key == "1" then
    v.zoom = key == "f" and 1 or "native"
  else
    v:magnify(key == "+" and 2 or 0.5, x, y)
  end
  draw(viewer, view)
end

local function mouse(viewer, view, key, x, y)
  if key == "<ScrollWheelUp>" or key == "<ScrollWheelDown>" then
    action(viewer, view, key == "<ScrollWheelUp>" and "+" or "-", x, y)
  elseif key == "<LeftMouse>" then
    view.drag = { x = x, y = y, pan = y < view.rows }
  elseif view.drag then
    local drag, v = view.drag, view.viewport
    local released = key == "<LeftRelease>"
    view.drag = nil
    if v and drag.pan then
      v:drag(x - drag.x, y - drag.y)
      if not released then
        drag.x, drag.y = x, y
        view.drag = drag
      end
      place(viewer, view)
    elseif released and y == view.height - 1 and drag.y == y and view.hits[x] and view.hits[x] == view.hits[drag.x] then
      action(viewer, view, view.hits[x])
    end
  end
end

local function mappings(viewer)
  local multiple = #viewer.sources > 1
  local keys = {
    ["<Esc>"] = "q",
    ["0"] = "f",
    ["="] = "+",
    ["<Left>"] = multiple and "[i" or "h",
    ["<Right>"] = multiple and "]i" or "l",
    ["<Up>"] = "k",
    ["<Down>"] = "j",
  }
  for _, key in ipairs({ "q", "+", "-", "f", "1", "h", "j", "k", "l", "r", "R", "s", "[i", "]i" }) do
    keys[key] = key
  end
  for lhs, key in pairs(keys) do
    vim.keymap.set("n", lhs, function()
      local view = viewer.views[api.nvim_get_current_win()]
      if view then
        action(viewer, view, key)
      end
    end, { buffer = viewer.buf, nowait = true, silent = true })
  end
  for _, key in ipairs({ "<LeftMouse>", "<LeftDrag>", "<LeftRelease>", "<ScrollWheelUp>", "<ScrollWheelDown>" }) do
    vim.keymap.set("n", key, function()
      local win = api.nvim_get_current_win()
      local view = viewer.views[win]
      local p = vim.fn.getmousepos()
      if not view or p.winid ~= win then
        if view then
          view.drag = nil
        end
        return key
      end
      local x, y = p.screencol - view.col, p.screenrow - view.row
      if x < 0 or x >= view.width or y < 0 or y >= view.height then
        view.drag = nil
        return key
      end
      vim.schedule(function()
        if api.nvim_get_current_win() == win and viewer.views[win] == view then
          mouse(viewer, view, key, x, y)
        end
      end)
      return ""
    end, { buffer = viewer.buf, expr = true, silent = true })
  end
end

---@param buf integer
---@param sources ImageSource[]
---@param index integer 从 1 开始
function M.attach(buf, sources, index)
  if viewers[buf] then
    detach(viewers[buf])
  end
  local bo = vim.bo[buf]
  local viewer = {
    buf = buf,
    sources = sources,
    index = index,
    angle = 0,
    views = {},
    saves = {},
    temporary = bo.bufhidden == "wipe",
  }
  if viewer.temporary then
    viewer.origin = vim.fn.win_getid(vim.fn.winnr("#"))
  else
    -- 缓冲区只承载查看器，:w! 也不能用这段空正文覆盖原图。
    bo.buftype = "nowrite"
    bo.readonly = true
  end
  bo.swapfile = false
  bo.modifiable = false
  bo.modeline = false
  bo.filetype = "image"
  viewers[buf] = viewer
  mappings(viewer)
  api.nvim_create_autocmd("BufUnload", {
    buffer = buf,
    once = true,
    callback = function()
      detach(viewer)
    end,
  })
  kitty.when_supported(function(ok)
    viewer.supported = ok
    if active[viewer] then
      reload(viewer)
    end
  end)
  schedule()
end

return M
