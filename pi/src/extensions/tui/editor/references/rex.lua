local terminal = "com.superlogical.terminal"
local function preview(target)
  local modes = rex.block.call(terminal, "modes", { block_id = target })
  local screen = assert(rex.block.call(terminal, "format", {
    block_id = target,
    args = { format = "vt", trim = true, area = { from = { tag = "active", x = 0, y = 0 } } },
  }))
  return { text = screen.content, bottom = not modes or modes.screen ~= "alternate" }
end

local function layout()
  local view = assert(rex.session.view({}))
  local hosts = {}
  local list = rex.call("hosts.list", {})
  for _, host in ipairs(list and list.hosts or {}) do
    if host.host_id then
      hosts[host.host_id] = host.label
    end
  end

  local source, panes = nil, {}
  for index, window in ipairs(view.windows) do
    for _, layer in ipairs(window.layers) do
      for _, block in ipairs(layer.blocks or {}) do
        local id = block.block_id
        if id == rex.block_id then
          source = { tab = index, host = block.host_id }
        elseif block.creator_name == terminal then
          local process = rex.block.call(terminal, "process", { block_id = id })
          local modes = rex.block.call(terminal, "modes", { block_id = id })
          local foreground = process and process.foreground or {}
          panes[#panes + 1] = {
            id = id,
            index = index,
            tab = window.label or ("Tab " .. index),
            pane = block.label or foreground.name or id,
            host = block.host_id,
            hostLabel = hosts[block.host_id],
            program = foreground.name,
            pid = foreground.pid,
            cwd = foreground.cwd,
            home = process and process.home,
            exit = process and process.last_exit and process.last_exit.exit_code,
            screen = modes and modes.screen,
          }
        end
      end
    end
  end
  return { source = assert(source, "找不到当前 Pi 窗格"), panes = panes }
end

for line in io.lines() do
  local target = rex.json.decode(line).target
  local ok, result = pcall(target and preview or layout, target)
  print(rex.json.encode(ok and result or { error = tostring(result) }))
  io.flush()
end
