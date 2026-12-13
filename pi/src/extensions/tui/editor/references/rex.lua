local terminal = "com.superlogical.terminal"
local attached = {}
local previewBytes = 128 * 1024

local function ensureAttached(target)
  -- A preview can reopen an idle connection without requesting a new layout.
  if not attached[target.session_id] then
    assert(rex.session.attach({ session_id = target.session_id }))
    attached[target.session_id] = true
  end
end

local function preview(target)
  ensureAttached(target)
  local modes = rex.block.call(terminal, "modes", target)
  local primary = not modes or modes.screen ~= "alternate"
  local screen = assert(rex.block.call(terminal, "format", {
    session_id = target.session_id,
    block_id = target.block_id,
    args = {
      format = "vt",
      trim = true,
      area = { from = { tag = "active", x = 0, y = 0 } },
      max_bytes = previewBytes,
    },
  }))
  -- Servers that ignore area include scrollback. Read the tail directly, then keep only the live rows.
  local text = screen.content
  if screen.id then
    -- The offset counts raw bytes; the response limit counts JSON escapes (up to six bytes each).
    local tail = assert(rex.block.call(terminal, "blob_read", {
      session_id = target.session_id,
      block_id = target.block_id,
      args = { id = screen.id, offset = math.max(0, screen.total - previewBytes), max_bytes = 6 * previewBytes },
    }))
    text = tail.data
  end
  local size = primary and assert(rex.block.call(terminal, "size", target))
  return { text = text, rows = size and size.rows or nil }
end

local function details(target)
  ensureAttached(target)
  local process = rex.block.call(terminal, "process", target)
  local modes = rex.block.call(terminal, "modes", target)
  local foreground = process and process.foreground or {}
  return {
    program = foreground.name,
    pid = foreground.pid,
    cwd = foreground.cwd,
    home = process and process.home,
    exit = process and process.last_exit and process.last_exit.exit_code,
    screen = modes and modes.screen,
  }
end

local function hostLabels()
  local labels = {}
  local list = rex.call("hosts.list", {})
  for _, host in ipairs(list and list.hosts or {}) do
    if host.host_id then
      labels[host.host_id] = host.label
    end
  end
  return labels
end

local function layout(source)
  local ids = {}
  for _, session in ipairs(assert(rex.call("session.list", {})).sessions or {}) do
    ids[#ids + 1] = session.session_id
  end

  -- A single request attaches to all surviving sessions and returns their views.
  local snapshot = assert(rex.call("session.bootstrap", {
    event_scope = "session",
    attach_session_ids = #ids > 0 and ids or nil,
  }))
  local result = { host = snapshot.server_status.host_id, panes = {}, servers = source and rex.servers() }
  local hosts
  attached = {}
  for _, entry in ipairs(snapshot.attached_sessions or {}) do
    local view = entry.view
    attached[view.session_id] = true
    for index, window in ipairs(view.windows or {}) do
      for _, layer in ipairs(window.layers) do
        for _, block in ipairs(layer.blocks or {}) do
          local id = block.block_id
          if id == source then
            result.source = { session = view.session_id, tab = index }
          elseif block.creator_name == terminal then
            if block.host_id ~= result.host then
              hosts = hosts or hostLabels()
            end
            local target = { session_id = view.session_id, block_id = id }
            result.panes[#result.panes + 1] = {
              target = target,
              session = view.label or view.session_id,
              index = index,
              tab = window.label or ("Tab " .. index),
              pane = block.label,
              host = block.host_id,
              hostLabel = hosts and hosts[block.host_id],
              details = source and details(target),
            }
          end
        end
      end
    end
  end
  return result
end

local methods = { layout = layout, preview = preview, details = details }
for line in io.lines() do
  local request = rex.json.decode(line)
  local ok, result = pcall(methods[request.method], request.target)
  print(rex.json.encode(ok and result or { error = tostring(result) }))
  io.flush()
end
