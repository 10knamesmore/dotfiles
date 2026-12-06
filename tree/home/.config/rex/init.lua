rex.bind("f2", "client.tab.rename")
rex.bind("ctrl+shift+r", "client.tab.rename")
rex.bind("ctrl+shift+enter", "pane.split", { direction = "auto" })
rex.bind("ctrl+shift+t", "client.tab.new")
rex.bind("ctrl+shift+left", "client.tab.previous")
rex.bind("ctrl+shift+right", "client.tab.next")
rex.bind("ctrl+shift+[", "pane.focus_previous")
rex.bind("ctrl+shift+]", "pane.focus_next")
rex.bind("ctrl+shift+n", "client.window.new")
rex.bind("alt+backspace", "pane.send_key", { key = "delete" })

require("pi-open-file")

local function active_window(view)
  for _, window in ipairs(view.windows or {}) do
    if window.window_id == view.active_window_id then
      return window
    end
  end
end

local function active_block(view)
  local window = active_window(view)
  return window and window.focused_block_id
end

local function focus_or_yabai(pane_direction, window_direction)
  return function()
    local before, err = rex.session.view{}
    if err ~= nil then
      error(err, 0)
    end

    _, err = rex.session.focus_direction{
      direction = pane_direction,
      wrap = false,
    }
    if err ~= nil then
      error(err, 0)
    end

    local after, err = rex.session.view{}
    if err ~= nil then
      error(err, 0)
    end

    if active_block(before) ~= active_block(after) then
      return true
    end

    local result, exec_error = rex.exec({
      "/opt/homebrew/bin/yabai",
      "-m",
      "window",
      "--focus",
      window_direction,
    })
    if result == nil then
      error(exec_error, 0)
    end
    if not result.ok then
      rex.log("warn", result.stderr)
    end

    return true
  end
end

rex.bind("cmd+h", focus_or_yabai("left", "west"))
rex.bind("cmd+j", focus_or_yabai("down", "south"))
rex.bind("cmd+k", focus_or_yabai("up", "north"))
rex.bind("cmd+l", focus_or_yabai("right", "east"))

local function find_pane(node, block_id, parent, sibling)
  if node.block_id == block_id then return node, parent, sibling end
  if node.split then
    local split = node.split
    local pane, pane_parent, pane_sibling = find_pane(split.before, block_id, node, split.after)
    if pane then return pane, pane_parent, pane_sibling end
    return find_pane(split.after, block_id, node, split.before)
  end
end

local function pane_at_after_removal(node, point, parent, sibling)
  local rect = { unpack(node.rect) }
  while true do
    if node == parent then node = sibling end
    local split = node.split
    if not split then return node, rect end
    local axis = split.direction == "horizontal" and 1 or 2
    local first_size = rect[axis + 2] * split.ratio
    local divider = rect[axis] + first_size
    if point[axis] < divider then
      rect[axis + 2] = first_size
      node = split.before
    else
      rect[axis] = divider
      rect[axis + 2] = rect[axis + 2] - first_size
      node = split.after
    end
  end
end

local function first_block(node)
  while node.split do node = node.split.before end
  return node.block_id
end

-- move_block takes a pane as its anchor. Reattach each branch to its first pane.
local function restore_branches(node)
  local split = node.split
  if not split then return end
  assert(rex.session.move_block{
    block_id = first_block(split.after),
    anchor_block_id = first_block(split.before),
    direction = split.direction,
    side = "after",
    ratio = split.ratio,
  })
  restore_branches(split.before)
  restore_branches(split.after)
end

rex.action{
  name = "toggle_split_direction",
  title = "Toggle Split Direction",
  run = function(ctx)
    local view = assert(rex.session.view{})
    local window = active_window(view)
    local layout = window and window.layers[1].layout
    if not layout then return end
    local pane, parent, sibling = find_pane(layout, ctx.block_id)
    if not parent then return end
    local split = parent.split
    assert(rex.session.move_block{
      block_id = first_block(sibling),
      anchor_block_id = pane.block_id,
      direction = split.direction == "horizontal" and "vertical" or "horizontal",
      side = split.before.block_id == pane.block_id and "after" or "before",
      ratio = split.ratio,
    })
    restore_branches(sibling)
    assert(rex.session.focus_block{ block_id = pane.block_id })
  end,
}

rex.bind("cmd+s", "toggle_split_direction")
rex.bind("cmd+0", "pane.balance")

local function viewport_aspect(tiled, pane, zoomed_block_id)
  for _, block in ipairs(tiled.blocks) do
    if block.block_id == pane.block_id and block.creator_name == "com.superlogical.terminal" then
      local size = rex.block.call(block.creator_name, "size", { block_id = pane.block_id })
      if size then
        local width = size.columns * size.cell_width_px
        local height = size.rows * size.cell_height_px
        if width > 0 and height > 0 then
          local rect = pane.block_id == zoomed_block_id and tiled.layout.rect or pane.rect
          return (width / rect[3]) / (height / rect[4])
        end
      end
    end
  end
end

local function move_tiled_pane(move)
  local view, err = rex.session.view{}
  if err ~= nil then
    error(err, 0)
  end
  local window = active_window(view)
  local tiled = window and window.layers and window.layers[1]
  if not tiled or not tiled.layout or not window.focused_block_id then return end
  local source, parent, sibling = find_pane(tiled.layout, window.focused_block_id)
  if not parent then return end

  local rect, axis = source.rect, move.axis
  local point = { rect[1] + rect[3] / 2, rect[2] + rect[4] / 2 }
  point[axis] = move.step < 0 and rect[axis] - 1e-9 or rect[axis] + rect[axis + 2] + 1e-9
  if point[axis] < 0 or point[axis] >= 1 then return end
  local anchor, landing_rect = pane_at_after_removal(tiled.layout, point, parent, sibling)

  if anchor == sibling then
    _, err = rex.session.swap_blocks{ block_id = source.block_id, other_block_id = anchor.block_id }
  else
    local aspect = viewport_aspect(tiled, anchor, window.zoomed_block_id)
      or viewport_aspect(tiled, source, window.zoomed_block_id)
      or 1
    local split_axis = landing_rect[3] * aspect > landing_rect[4] and 1 or 2
    local divider = landing_rect[split_axis] + landing_rect[split_axis + 2] / 2
    _, err = rex.session.move_block{
      block_id = source.block_id,
      anchor_block_id = anchor.block_id,
      direction = split_axis == 1 and "horizontal" or "vertical",
      side = point[split_axis] < divider and "before" or "after",
    }
  end
  if err ~= nil then
    error(err, 0)
  end
end

for _, move in ipairs({
  { key = "h", axis = 1, step = -1 },
  { key = "j", axis = 2, step = 1 },
  { key = "k", axis = 2, step = -1 },
  { key = "l", axis = 1, step = 1 },
}) do
  local function move_pane()
    move_tiled_pane(move)
    return true
  end
  rex.bind("ctrl+shift+" .. move.key, move_pane)
  rex.bind("shift+cmd+" .. move.key, move_pane)
end

rex.bind("ctrl+cmd+h", "pane.resize", { direction = "left", amount = 5 })
rex.bind("ctrl+cmd+j", "pane.resize", { direction = "down", amount = 5 })
rex.bind("ctrl+cmd+k", "pane.resize", { direction = "up", amount = 5 })
rex.bind("ctrl+cmd+l", "pane.resize", { direction = "right", amount = 5 })
