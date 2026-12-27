local M = {}
local api = vim.api
local files = require("mini.files")
local image = require("utils.mini-files.image")

local duration = { slide = 120, preview = 80 }
local explorers = {}

local function animate(id, ms, draw)
  -- Snacks 的整数线性动画每步走一帧，第一帧立即执行。
  local frames = math.ceil(ms * Snacks.config.animate.fps / 1000)
  draw(0)
  Snacks.animate(0, frames + 1, function(step)
    if step == 1 then
      return
    end
    local t = (step - 1) / frames
    draw(1 - (1 - t) ^ 2)
  end, { id = id, int = true, easing = "linear", duration = { step = ms / frames } })
end

local function lerp(a, b, t)
  return math.floor(a + (b - a) * t + 0.5)
end

local function move(win, previous, from, target, ms)
  local id = "mini-files-layout:" .. win
  -- CursorMoved 会再次写入最终布局，保留已播放到的位置和剩余时间。
  if previous and previous.win == win and vim.deep_equal(previous.target, target) then
    if previous.current ~= previous.target then
      api.nvim_win_set_config(win, previous.current)
    end
    return previous
  end

  Snacks.animate.del(id)
  local pane = { win = win, current = target, target = target }
  if not from or vim.deep_equal(from, target) or image.is_preview(win) then
    return pane
  end

  animate(id, ms, function(t)
    if not api.nvim_win_is_valid(win) then
      Snacks.animate.del(id)
      return
    end
    if t == 1 then
      pane.current = target
    else
      local col = lerp(from.col, target.col, t)
      pane.current = {
        relative = "editor",
        row = target.row,
        col = col,
        width = lerp(from.col + from.width, target.col + target.width, t) - col,
        height = lerp(from.height, target.height, t),
      }
    end
    api.nvim_win_set_config(win, pane.current)
  end)
  return pane
end

local function update(args)
  local state = assert(files.get_explorer_state(), "MiniFilesWindowUpdate requires an active explorer")
  -- 等最后一列的图片和边框都更新完，再一起读取本轮布局。
  if state.windows[#state.windows].win_id ~= args.data.win_id then
    return
  end

  local tab = api.nvim_get_current_tabpage()
  local explorer = explorers[tab] or { panes = {} }
  local focus = state.branch[state.depth_focus]
  local preview = state.branch[state.depth_focus + 1]
  local sliding = explorer.focus and explorer.focus ~= focus
  local panes = {}
  for _, window in ipairs(state.windows) do
    local win, path = window.win_id, window.path
    local cfg = api.nvim_win_get_config(win)
    local target = { relative = "editor", row = cfg.row, col = cfg.col, width = cfg.width, height = cfg.height }
    -- mini.files 按列复用窗口；进退目录时，同一路径可能换到另一个窗口。
    local previous = explorer.panes[path]
    local from
    if sliding then
      if previous then
        from = previous.current
      else
        -- 焦点列过窄时 Neovim 会横向滚动，展开后仍会遮住文件名开头。
        from = vim.deepcopy(target)
        from.width = math.min(files.config.windows.width_nofocus, cfg.width)
        if cfg.col > 0 or vim.fs.dirname(focus) == explorer.focus then
          from.col = cfg.col + cfg.width - from.width
        end
      end
    elseif path == preview then
      local old = explorer.panes[explorer.preview]
      if old and old.current.height ~= cfg.height then
        from = vim.deepcopy(target)
        from.height = old.current.height
      end
    end
    panes[path] = move(win, previous, from, target, sliding and duration.slide or duration.preview)
  end

  explorers[tab] = { focus = focus, preview = preview, panes = panes }
end

function M.setup()
  local group = api.nvim_create_augroup("MiniFilesAnimate", { clear = true })
  api.nvim_create_autocmd("User", { group = group, pattern = "MiniFilesWindowUpdate", callback = update })
  api.nvim_create_autocmd("User", {
    group = group,
    pattern = "MiniFilesExplorerClose",
    callback = function()
      explorers[api.nvim_get_current_tabpage()] = nil
    end,
  })
end

return M
