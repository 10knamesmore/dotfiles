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
          local overlap = rect and math.min(source[2] + source[4], rect[2] + rect[4]) - math.max(source[2], rect[2])
          if
            block.creator_name == terminal
            and block.host_id == host
            and rect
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

local function shell_word(value)
  return "$'"
    .. value:gsub("[\\'%c]", function(char)
      return string.format("\\x%02x", string.byte(char))
    end)
    .. "'"
end

rex.action({
  name = "open_file",
  title = "Open File Link",
  args = { cwd = "string", path = "string", line = "integer?" },
  run = function(ctx, args)
    local view, err = rex.session.view({})
    if not view then
      error(err, 0)
    end
    local config = os.getenv("XDG_CONFIG_HOME") or os.getenv("HOME") .. "/.config"
    local command = {
      "/usr/bin/env",
      "PATH=" .. os.getenv("HOME") .. "/.local/bin:/opt/homebrew/bin:/usr/local/bin:" .. os.getenv("PATH"),
      "nvim",
      "--headless",
      "-u",
      "NONE",
      "-i",
      "NONE",
      "-l",
      config .. "/rex/nvim-open.lua",
      ctx.block_id,
      args.path,
      tostring(args.line or ""),
    }
    for _, candidate in ipairs(right_neighbors(view, ctx.block_id)) do
      local process = rex.block.call(terminal, "process", { block_id = candidate.id })
      local foreground = process and process.foreground
      if foreground and foreground.name == "nvim" then
        command[#command + 1] = candidate.id
        command[#command + 1] = tostring(foreground.pid)
      end
    end
    local result = assert(rex.exec(command, { timeout = 5 }))
    if not result.ok then
      error(result.stderr, 0)
    end
    if result.stdout ~= "" then
      local block = rex.json.decode(result.stdout).block
      if type(block) == "string" then
        assert(rex.session.focus_block({ block_id = block }))
      end
      return
    end

    local position = args.line and (" +" .. args.line) or ""
    local input = "PI_ORIGIN_BLOCK="
      .. shell_word(ctx.block_id)
      .. " nvim"
      .. position
      .. " -- "
      .. shell_word(args.path)
    local split, split_err = rex.session.new_split({
      anchor_id = ctx.block_id,
      direction = "horizontal",
      side = "after",
      focus = true,
      layout = rex.layout.block({
        flavor = terminal .. ".shell",
        options = { cwd = args.cwd, initial_input = input .. "\n" },
      }),
    })
    if not split then
      error(split_err, 0)
    end
  end,
})
