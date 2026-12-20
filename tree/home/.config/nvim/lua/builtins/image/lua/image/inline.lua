local M = {}
local api = vim.api
local kitty = require("image.kitty")
local placeholder = require("image.placeholder")
local views = {}

local function remove(view, entry)
  if entry.cancel then
    entry.cancel()
  end
  if entry.id then
    if api.nvim_buf_is_loaded(view.buf) then
      for _, mark in ipairs(entry.marks) do
        api.nvim_buf_del_extmark(view.buf, view.ns, mark)
      end
    end
    kitty.free(entry.id)
  end
end

local function restore_options(win, view)
  if view.options and api.nvim_win_is_valid(win) and api.nvim_win_get_buf(win) == view.buf then
    local wo = vim.wo[win][0]
    wo.concealcursor, wo.conceallevel = view.options.cursor, view.options.level
  end
end

local function close(win)
  local view = views[win]
  views[win] = nil
  for _, entry in pairs(view.entries) do
    remove(view, entry)
  end
  view.entries = {}
  restore_options(win, view)
end

local function close_buffer(buf)
  for win, view in pairs(views) do
    if view.buf == buf then
      close(win)
    end
  end
end

local function draw(view, entry)
  local buf, ns = view.buf, view.ns
  local item, picture = entry.item, entry.picture
  local rows = item.inline and 1 or math.max(1, math.floor(view.height / 2))
  local w, h = kitty.fit(picture.width, picture.height, view.width, rows, item.inline)
  entry.id = kitty.upload(picture.png)
  local grid = kitty.grid(entry.id, w, h)
  entry.marks = {}
  local function mark(row, col, opts)
    table.insert(entry.marks, api.nvim_buf_set_extmark(buf, ns, row, col, opts))
  end
  local row, col = item.row, item.col
  local opts = { virt_lines = {} }
  if item.text then
    if item.fence then
      -- Markdown 高亮可以整行隐藏围栏，预览挂在第一行内容上。
      mark(row, 0, { end_row = row, end_col = 0, conceal_lines = "" })
      row, col = row + 1, 0
    end
    opts.conceal = ""
    opts.end_row, opts.end_col = item.last, item.finish
    if item.inline or col == 0 then
      opts.virt_text = { table.remove(grid, 1) }
      opts.virt_text_pos = "inline"
    end
    if item.last > row then
      local line = api.nvim_buf_get_lines(buf, item.last, item.last + 1, false)[1]
      if not line:sub(item.finish + 1):find("%S") then
        mark(row + 1, 0, { end_row = item.last, end_col = 0, conceal_lines = "" })
      end
    end
  end
  for _, chunk in ipairs(grid) do
    opts.virt_lines[#opts.virt_lines + 1] = { chunk }
  end
  mark(row, col, opts)
end

local function load(view, key, item)
  local entry = { item = item }
  view.entries[key] = entry
  local function done(picture)
    if view.entries[key] ~= entry then
      return
    end
    entry.cancel = nil
    entry.picture = picture
    if picture and api.nvim_buf_is_loaded(view.buf) and api.nvim_buf_get_changedtick(view.buf) == view.tick then
      draw(view, entry)
    end
  end
  if item.path then
    entry.cancel = require("image.convert").load({ path = item.path }, 0, done)
  else
    entry.cancel = require("image.math").render(item.lang, item.text, done)
  end
end

local function update(win, buf, collect)
  local view = views[win]
  if not view then
    local ns = api.nvim_create_namespace("image-document-" .. win)
    api.nvim__ns_set(ns, { wins = { win } })
    view = { buf = buf, ns = ns, entries = {} }
    views[win] = view
  end
  local info = vim.fn.getwininfo(win)[1]
  local width, height = math.max(1, info.width - info.textoff), info.height
  local tick = api.nvim_buf_get_changedtick(buf)
  local editing = win == api.nvim_get_current_win() and vim.fn.mode() ~= "n" and api.nvim_win_get_cursor(win)[1] - 1
  local first = info.topline - 1
  local stop = info.botline == 0 and first + height or info.botline
  if view.tick ~= tick or view.first ~= first or view.stop ~= stop then
    view.items = collect(buf, first, stop)
    view.first, view.stop = first, stop
  end
  local resized = width ~= view.width or height ~= view.height
  view.tick, view.width, view.height = tick, width, height
  local wanted = {}
  api.nvim_win_call(win, function()
    local math_visible = false
    for _, item in ipairs(view.items) do
      if not (editing and item.row <= editing and editing <= item.last) and vim.fn.foldclosed(item.row + 1) == -1 then
        wanted[item.row .. ":" .. item.col] = item
        math_visible = math_visible or item.text ~= nil
      end
    end
    if math_visible then
      local wo = vim.wo[0][0]
      view.options = view.options or { level = wo.conceallevel, cursor = wo.concealcursor }
      if wo.conceallevel < 2 then
        wo.conceallevel = 2
      end
      if not wo.concealcursor:find("n", 1, true) then
        wo.concealcursor = wo.concealcursor .. "n"
      end
    end
  end)
  for key, entry in pairs(view.entries) do
    if not vim.deep_equal(wanted[key], entry.item) then
      view.entries[key] = nil
      remove(view, entry)
    elseif entry.picture and (resized or not entry.id) then
      remove(view, entry)
      draw(view, entry)
    end
  end
  for key, item in pairs(wanted) do
    if not view.entries[key] then
      load(view, key, item)
    end
  end
end

local function at_cursor(view)
  local row, col = unpack(api.nvim_win_get_cursor(0))
  row = row - 1
  local first
  for _, entry in pairs(view.entries) do
    local item = entry.item
    if row >= item.row and row <= item.last then
      if (row > item.row or col >= item.col) and (row < item.last or col < item.finish) then
        return entry
      end
      if not first or item.col < first.item.col then
        first = entry
      end
    end
  end
  return first
end

local left_mouse = vim.keycode("<LeftMouse>")
local function click(open)
  local mouse = vim.fn.getmousepos()
  local view = views[mouse.winid]
  if not view or vim.fn.screenchar(mouse.screenrow, mouse.screencol) ~= placeholder.codepoint then
    return
  end
  -- 虚拟行没有独立的 buffer 行号。Kitty 占位符的前景色标识实际点中的图。
  local cell = api.nvim__inspect_cell(1, mouse.screenrow - 1, mouse.screencol - 1)
  for _, entry in pairs(view.entries) do
    if entry.id and entry.id == cell[2].foreground then
      vim.schedule(function()
        open(view.buf, entry)
      end)
      return ""
    end
  end
end

function M.setup(languages, collect, open)
  local group = api.nvim_create_augroup("ImageDocument", {})
  local attached = {}
  local function refresh()
    local visible = {}
    for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
      local buf = api.nvim_win_get_buf(win)
      if attached[buf] then
        visible[win] = buf
      end
    end
    for win, view in pairs(views) do
      if visible[win] ~= view.buf then
        close(win)
      end
    end
    for win, buf in pairs(visible) do
      update(win, buf, collect)
    end
  end
  local pending = false
  local function schedule()
    if pending or (not next(attached) and not next(views)) then
      return
    end
    pending = true
    vim.schedule(function()
      pending = false
      refresh()
    end)
  end
  local function attach(buf)
    if attached[buf] then
      close_buffer(buf)
      vim.keymap.del("n", "<leader>ci", { buffer = buf })
      attached[buf] = nil
    end
    if languages[vim.bo[buf].filetype] then
      attached[buf] = true
      vim.keymap.set("n", "<leader>ci", function()
        local view = views[api.nvim_get_current_win()]
        open(buf, view and at_cursor(view))
      end, { buffer = buf, desc = "查看文档图片或光标处的公式" })
    end
  end
  api.nvim_create_autocmd("FileType", {
    group = group,
    callback = function(ev)
      attach(ev.buf)
      schedule()
    end,
  })
  -- Neovim 在 BufWinLeave 之前保存当前 buffer 的窗口选项。
  api.nvim_create_autocmd("BufLeave", {
    group = group,
    callback = function()
      local win = api.nvim_get_current_win()
      if views[win] then
        restore_options(win, views[win])
        schedule()
      end
    end,
  })
  api.nvim_create_autocmd({ "BufWinLeave", "BufFilePost", "BufWipeout" }, {
    group = group,
    callback = function(ev)
      close_buffer(ev.buf)
      if ev.event == "BufWipeout" then
        attached[ev.buf] = nil
      end
      schedule()
    end,
  })
  api.nvim_create_autocmd({
    "BufWinEnter",
    "WinClosed",
    "TabEnter",
    "WinScrolled",
    "WinResized",
  }, { group = group, callback = schedule })
  api.nvim_create_autocmd({
    "ModeChanged",
    "TextChanged",
    "TextChangedI",
    "TextChangedP",
    "CursorMovedI",
  }, {
    group = group,
    callback = function(ev)
      if attached[ev.buf] then
        schedule()
      end
    end,
  })
  api.nvim_create_autocmd("OptionSet", { group = group, pattern = "concealcursor", callback = schedule })
  vim.on_key(function(key)
    if key == left_mouse and vim.fn.mode() == "n" then
      return click(open)
    end
  end, api.nvim_create_namespace("image-document-click"))
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_loaded(buf) then
      attach(buf)
    end
  end
  schedule()
end

return M
