local terminal = "com.superlogical.terminal"

local function collect_panes(node, panes)
  if node.block_id then
    panes[node.block_id] = node.rect
  else
    collect_panes(node.split.before, panes)
    collect_panes(node.split.after, panes)
  end
end

local function right_neighbors(view, source_id)
  for _, window in ipairs(view.windows) do
    for _, layer in ipairs(window.layers) do
      local panes = {}
      if layer.layout then
        collect_panes(layer.layout, panes)
      end
      local source = panes[source_id]
      if source then
        local host
        for _, block in ipairs(layer.blocks) do
          if block.block_id == source_id then
            host = block.host_id
          end
        end
        local candidates = {}
        for _, block in ipairs(layer.blocks) do
          local rect = panes[block.block_id]
          local overlap = math.min(source[2] + source[4], rect[2] + rect[4]) - math.max(source[2], rect[2])
          if
            block.creator_name == terminal
            and block.host_id == host
            and math.abs(rect[1] - source[1] - source[3]) < 1e-9
            and overlap > 0
          then
            candidates[#candidates + 1] = { id = block.block_id, overlap = overlap }
          end
        end
        table.sort(candidates, function(a, b)
          return a.overlap > b.overlap
        end)
        return candidates
      end
    end
  end
  error("The source Rex pane is not in a window.", 0)
end

rex.action {
  name = "pi_open_file",
  title = "Open Pi File Link",
  args = { cwd = "string", path = "string", line = "integer?" },
  run = function(ctx, args)
    local view, err = rex.session.view {}
    if not view then
      error(err, 0)
    end
    for _, candidate in ipairs(right_neighbors(view, ctx.block_id)) do
      local process, process_err = rex.block.call(terminal, "process", { block_id = candidate.id })
      if not process then
        error(process_err, 0)
      end
      local foreground = process.foreground
      if foreground and foreground.name == "nvim" then
        local config = os.getenv "XDG_CONFIG_HOME" or os.getenv "HOME" .. "/.config"
        local result, exec_err = rex.exec({
          foreground.path,
          "--headless",
          "-u",
          "NONE",
          "-i",
          "NONE",
          "-l",
          config .. "/rex/nvim-open.lua",
          candidate.id,
          tostring(foreground.pid),
          args.path,
          tostring(args.line or ""),
        }, { timeout = 5 })
        if not result then
          error(exec_err, 0)
        end
        if not result.ok then
          error(result.stderr, 0)
        end
        local focused, focus_err = rex.session.focus_block { block_id = candidate.id }
        if not focused then
          error(focus_err, 0)
        end
        return
      end
    end

    local command = { "nvim" }
    if args.line then
      command[#command + 1] = "+" .. args.line
    end
    command[#command + 1] = "--"
    command[#command + 1] = args.path
    local split, split_err = rex.session.new_split {
      anchor_id = ctx.block_id,
      direction = "horizontal",
      side = "after",
      focus = true,
      layout = rex.layout.block {
        flavor = terminal .. ".shell",
        options = { cwd = args.cwd, command = command, path_prepend = { os.getenv "HOME" .. "/.local/bin" } },
      },
    }
    if not split then
      error(split_err, 0)
    end
  end,
}
