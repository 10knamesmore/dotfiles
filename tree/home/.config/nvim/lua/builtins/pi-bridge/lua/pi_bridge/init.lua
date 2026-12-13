local M = {}
local uv = vim.uv
local record, registry_path, monitor
local pairing, agent, preview
local origin, declined

function M.log(event, fields)
  local entry = fields or {}
  entry.event = event
  entry.at = os.time()
  local directory = vim.fn.stdpath("state")
  vim.fn.mkdir(directory, "p")
  local fd = uv.fs_open(directory .. "/pi-nvim.log", "a", 384)
  if fd then
    uv.fs_write(fd, vim.json.encode(entry) .. "\n", -1)
    uv.fs_close(fd)
  end
end

function M.fail(reason, fields)
  M.log(reason, fields)
  error("pi-nvim: " .. reason, 0)
end

local function publish(block)
  local temporary = registry_path .. ".tmp"
  local next_record = vim.tbl_extend("force", record, { paired_rex_block = block or vim.NIL })
  local payload = vim.json.encode(next_record)
  local fd = assert(uv.fs_open(temporary, "w", 384))
  local written = uv.fs_write(fd, payload, 0)
  uv.fs_close(fd)
  if written ~= #payload or not uv.fs_rename(temporary, registry_path) then
    uv.fs_unlink(temporary)
    M.fail("registry_write_failed")
  end
  record = next_record
end

local function alive(channel)
  local info = vim.api.nvim_get_chan_info(channel)
  return info.mode == "rpc" and info.stream == "socket"
end

local function redraw()
  if package.loaded.lualine and not preview then
    require("lualine").refresh({ place = { "statusline" }, force = true })
  end
  vim.cmd.redrawstatus()
end

local function stop_preview()
  if not preview then
    return
  end
  local saved = preview
  preview = nil
  vim.o.laststatus = saved.laststatus
  vim.go.statusline = saved.global
  if vim.api.nvim_win_is_valid(saved.window) then
    vim.wo[saved.window].statusline = saved.statusline
  end
  if package.loaded.lualine then
    require("lualine").hide({ place = { "statusline" }, unhide = true })
  end
  redraw()
end

local function release_agent(close)
  local previous = agent
  if not previous then
    return
  end
  -- Cancellation can invoke an LSP callback synchronously.
  agent = nil
  for _, request in pairs(previous.pending) do
    if request.request_id then
      pcall(request.client.cancel_request, request.client, request.request_id)
    end
  end
  if close then
    pcall(vim.fn.chanclose, previous.channel)
  end
end

local function changed()
  vim.api.nvim_exec_autocmds("User", { pattern = "PiConnectionChanged", data = { connected = pairing ~= nil } })
  redraw()
end

local function unpair(reason)
  local previous = pairing
  if not previous then
    return
  end
  pairing = nil
  for _, cancel in pairs(previous.references) do
    cancel()
  end
  release_agent(true)
  publish(nil)
  M.log("unpaired", { channel = previous.channel, reason = reason })
  changed()
end

local function check_channels()
  if preview and not alive(preview.channel) then
    stop_preview()
  end
  if pairing and not alive(pairing.channel) then
    unpair("channel_closed")
  elseif agent and not alive(agent.channel) then
    release_agent(false)
  end
  if not pairing and not preview then
    monitor:stop()
  end
end

local function watch_channels()
  if not monitor:is_active() then
    monitor:start(500, 500, vim.schedule_wrap(check_channels))
  end
end

local function verify(instance_id)
  if not record or instance_id ~= record.instance_id then
    M.fail("instance_mismatch")
  end
  check_channels()
end

function M.preview(channel, instance_id, enabled)
  verify(instance_id)
  if not enabled then
    if preview and preview.channel == channel then
      stop_preview()
    end
    return
  end
  if preview then
    preview.channel = channel
    return
  end
  preview = {
    channel = channel,
    laststatus = vim.o.laststatus,
    global = vim.go.statusline,
    window = vim.api.nvim_get_current_win(),
    statusline = vim.wo.statusline,
  }
  watch_channels()
  if package.loaded.lualine then
    require("lualine").hide({ place = { "statusline" } })
  end
  vim.api.nvim_set_hl(0, "PiPreview", { bg = "#b4befe", fg = "#1e1e2e", bold = true })
  vim.o.laststatus = 3
  vim.o.statusline = "%#PiPreview# ◉ Pi · 正在预览 %= %f %m %="
  vim.cmd.redrawstatus()
end

local function hint(block)
  origin = block
  declined = nil
  vim.defer_fn(function()
    if origin == block then
      origin = nil
    end
  end, 5000)
end

function M.details(_, instance_id)
  verify(instance_id)
  local roots = {}
  for _, client in ipairs(vim.lsp.get_clients()) do
    if client.root_dir then
      roots[client.root_dir] = true
    end
    for _, folder in ipairs(client.workspace_folders or {}) do
      roots[vim.uri_to_fname(folder.uri)] = true
    end
  end
  local connection = pairing and pairing.identity
  return {
    cwd = vim.fn.getcwd(),
    current_file = vim.api.nvim_buf_get_name(0),
    workspace_roots = vim.fn.sort(vim.tbl_keys(roots)),
    session_id = connection and connection.session_id or vim.NIL,
    origin = origin or vim.NIL,
    declined = declined or vim.NIL,
  }
end

local function current_selection()
  local mode = vim.fn.mode()
  if mode == "V" or mode == "S" then
    return { kind = "line", anchor = vim.fn.line("v") }
  end
  if mode == "v" or mode == "s" then
    return { kind = "char", anchor = vim.fn.line("v"), start_col = vim.fn.charcol("v"), end_col = vim.fn.charcol(".") }
  end
  if mode == "\22" or mode == "\19" then -- Ctrl-V / Ctrl-S
    local anchor = vim.fn.virtcol("v", true)
    local cursor = vim.fn.virtcol(".", true)
    return {
      kind = "block",
      anchor = vim.fn.line("v"),
      start_col = math.min(anchor[1], cursor[1]),
      end_col = math.max(anchor[2], cursor[2]),
    }
  end
end

local function current_location()
  return {
    path = vim.api.nvim_buf_get_name(0),
    buffer = vim.api.nvim_get_current_buf(),
    version = vim.api.nvim_buf_get_changedtick(0),
    line = vim.api.nvim_win_get_cursor(0)[1],
    modified = vim.bo.modified,
    selection = current_selection(),
  }
end

local function notify_location()
  if not pairing then
    return
  end
  local location = current_location()
  if vim.deep_equal(location, pairing.location) then
    return
  end
  pairing.location = location
  pcall(vim.rpcnotify, pairing.channel, "pi_nvim_location", location)
end

function M.pair(channel, instance_id, identity, automatic)
  verify(instance_id)
  if pairing or not alive(channel) then
    M.fail("already_paired_or_closed")
  end
  if automatic and ((origin and origin ~= identity.rex_block) or declined == identity.session_id) then
    M.fail("automatic_pairing_declined")
  end
  publish(identity.rex_block)
  pairing = {
    channel = channel,
    identity = identity,
    connected_at = os.time(),
    location = current_location(),
    references = {},
  }
  origin, declined = nil, nil
  watch_channels()
  changed()
  return pairing.location
end

function M.reference(channel, instance_id, operation, arg, id)
  verify(instance_id)
  if not pairing or pairing.channel ~= channel then
    M.fail("pairing_mismatch")
  end
  local references = require("pi_bridge.references")
  if operation == "list" then
    return references.list(current_location())
  elseif operation == "preview" then
    return references.preview(arg)
  end
  references.request(pairing, id, operation, arg)
end

local function verify_surface(channel, instance_id)
  verify(instance_id)
  if not pairing or pairing.channel ~= channel then
    M.fail("pairing_mismatch")
  end
end

-- Read the range, version and text in one editor callback, including unsaved edits.
function M.surface_snapshot(channel, instance_id)
  verify_surface(channel, instance_id)
  if vim.bo.buftype ~= "" then
    return vim.NIL
  end
  local item = current_location()
  local anchor = item.selection and item.selection.anchor or item.line
  item.first = math.min(anchor, item.line)
  item.last = math.max(anchor, item.line)
  item.start = math.max(1, item.line - 6)
  local stop = math.min(vim.api.nvim_buf_line_count(0), item.line + 6)
  local function size(first, last)
    return vim.api.nvim_buf_get_offset(0, last) - vim.api.nvim_buf_get_offset(0, first - 1)
  end
  if size(item.start, stop) <= 65536 then
    item.preview = vim.api.nvim_buf_get_lines(0, item.start - 1, stop, false)
  else
    item.preview = {}
  end
  if item.last - item.first >= 256 or size(item.first, item.last) > 32768 then
    item.tooLarge = true
    item.text = ""
  elseif item.selection then
    local mode = ({ line = "V", char = "v", block = "\22" })[item.selection.kind]
    item.text = table.concat(
      vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos("."), {
        type = mode,
        exclusive = vim.o.selection == "exclusive",
      }),
      "\n"
    )
  else
    item.text = vim.api.nvim_get_current_line()
  end
  return item
end

function M.surface_open(channel, instance_id, item)
  verify_surface(channel, instance_id)
  local buf = item.buffer
  if
    not vim.api.nvim_buf_is_loaded(buf)
    or vim.api.nvim_buf_get_name(buf) ~= item.path
    or vim.api.nvim_buf_get_changedtick(buf) ~= item.version
  then
    M.fail("snapshot_expired")
  end
  local win = vim.fn.bufwinid(buf)
  if win ~= -1 then
    vim.api.nvim_set_current_win(win)
  else
    vim.api.nvim_set_current_buf(buf)
  end
  vim.api.nvim_win_set_cursor(0, { item.line, 0 })
  vim.cmd.normal({ args = { "zv" }, bang = true })
  return true
end

function M.cancel_reference(channel, instance_id, id)
  if record and record.instance_id == instance_id and pairing and pairing.channel == channel then
    local cancel = pairing.references[id]
    if cancel then
      cancel()
    end
  end
end

function M.update(channel, instance_id, name, model)
  verify(instance_id)
  if pairing and pairing.channel == channel then
    pairing.identity.name = name
    pairing.identity.model = model
    redraw()
  end
end

function M.unpair(channel, instance_id)
  verify(instance_id)
  if pairing and pairing.channel == channel then
    unpair("pi_disconnect")
  end
end

function M.open_file(instance_id, block, source, paired, path, line)
  verify(instance_id)
  if
    record.rex_block ~= block
    or (paired and (not pairing or pairing.identity.rex_block ~= source))
    or (not paired and pairing)
  then
    return false
  end
  if origin and origin ~= source then
    return false
  end
  vim.cmd("drop " .. vim.fn.fnameescape(path))
  if type(line) == "number" then
    vim.api.nvim_win_set_cursor(0, { math.min(line, vim.api.nvim_buf_line_count(0)), 0 })
    vim.cmd.normal({ args = { "zv" }, bang = true })
  end
  if not pairing then
    hint(source)
    -- Wake the directory watcher for an existing editor without storing the hint.
    local now = uv.gettimeofday()
    assert(uv.fs_utime(registry_path, now, now))
  end
  return true
end

function M.connect(channel, identity, instance_id)
  verify(instance_id)
  if
    not pairing
    or identity.session_id ~= pairing.identity.session_id
    or identity.pairing_id ~= pairing.identity.pairing_id
  then
    M.fail("pairing_mismatch")
  end
  if agent or channel == pairing.channel or not alive(channel) then
    M.fail("agent_unavailable")
  end
  agent = { channel = channel, pid = identity.pid, pending = {} }
  return record
end

function M.require_owner(channel)
  check_channels()
  if not agent or agent.channel ~= channel then
    M.fail("not_owner", { channel = channel })
  end
  return agent
end

function M.is_owner(connection)
  check_channels()
  return agent == connection
end

function M.disconnect(channel)
  M.require_owner(channel)
  release_agent(false)
end

function M.begin_operation(channel, operation)
  local connection = M.require_owner(channel)
  connection.operation = operation
  connection.operation_started_at = os.time()
end

function M.end_operation(channel)
  local connection = M.require_owner(channel)
  connection.operation = nil
  connection.operation_started_at = nil
end

function M.statusline()
  local pid = tostring(uv.os_getpid())
  if not pairing then
    return pid
  end
  local model = pairing.identity.model
  if model == vim.NIL then
    return "◆ " .. pid
  end
  return "◆ " .. pid .. " · " .. model.name:gsub("[%c]", " "):gsub("%%", "%%%%")
end

local function show_connection()
  check_channels()
  local lines = { "Neovim: " .. record.instance_id, "Socket: " .. record.socket }
  if pairing then
    local pi = pairing.identity
    vim.list_extend(lines, {
      "Pi: " .. pi.name .. " (PID " .. pi.pid .. ", RPC " .. pairing.channel .. ")",
      "Session: " .. pi.session_id,
      "Directory: " .. pi.cwd,
      "Connected: " .. os.date("%Y-%m-%d %H:%M:%S", pairing.connected_at),
    })
    if pi.model ~= vim.NIL then
      lines[#lines + 1] = "Model: " .. pi.model.name .. " (" .. pi.model.provider .. "/" .. pi.model.id .. ")"
    end
    if agent then
      lines[#lines + 1] = "Worker: " .. agent.pid .. " (RPC " .. agent.channel .. ")"
      if agent.operation then
        lines[#lines + 1] = "Operation: "
          .. agent.operation
          .. " since "
          .. os.date("%H:%M:%S", agent.operation_started_at)
      end
    end
  else
    lines[#lines + 1] = "Pi: disconnected"
  end
  vim.notify(table.concat(lines, "\n"), vim.log.levels.INFO, { title = "Pi connection" })
end

local function setup()
  if record then
    return
  end
  local base = vim.env[uv.os_uname().sysname == "Darwin" and "TMPDIR" or "XDG_RUNTIME_DIR"]
  assert(base and base ~= "", "missing runtime directory")
  local directory = vim.fs.joinpath(base, "pi-nvim")
  uv.fs_mkdir(directory, 448)
  local stat = uv.fs_lstat(directory)
  if not stat or stat.type ~= "directory" or stat.uid ~= uv.getuid() or not uv.fs_chmod(directory, 448) then
    M.fail("registry_directory_not_private")
  end
  local id = string.format("%d-%s", uv.os_getpid(), vim.text.hexencode(uv.random(4)))
  local socket = vim.v.servername
  if socket == "" then
    socket = vim.fn.serverstart(directory .. "/" .. id .. ".sock")
  end
  assert(socket:sub(1, 1) == "/", "unix_socket_required")
  record = {
    instance_id = id,
    pid = uv.os_getpid(),
    started_at = os.time(),
    socket = socket,
    rex_block = vim.env.REX_BLOCK or vim.NIL,
  }
  if vim.env.PI_ORIGIN_BLOCK then
    hint(vim.env.PI_ORIGIN_BLOCK)
    vim.env.PI_ORIGIN_BLOCK = nil
  end
  registry_path = directory .. "/" .. id .. ".json"
  monitor = assert(uv.new_timer())
  local group = vim.api.nvim_create_augroup("PiBridge", { clear = true })
  vim.api.nvim_create_autocmd({
    "BufEnter",
    "BufFilePost",
    "WinEnter",
    "CursorMoved",
    "CursorMovedI",
    "ModeChanged",
    "BufWritePost",
    "TextChanged",
    "TextChangedI",
  }, {
    group = group,
    callback = notify_location,
  })
  vim.api.nvim_create_autocmd("VimLeavePre", {
    group = group,
    callback = function()
      monitor:close()
      uv.fs_unlink(registry_path)
    end,
  })
  vim.api.nvim_create_user_command("PiConnection", show_connection, { desc = "Show Pi pairing and RPC channels" })
  vim.api.nvim_create_user_command("PiDisconnect", function()
    if pairing then
      local channel = pairing.channel
      declined = pairing.identity.session_id
      unpair("user_disconnect")
      pcall(vim.fn.chanclose, channel)
    end
  end, { desc = "Disconnect Pi and its Python worker" })
  publish(nil)
end

function M.setup()
  local ok, err = pcall(setup)
  if not ok then
    vim.notify("Pi connection unavailable: " .. tostring(err), vim.log.levels.WARN)
  end
  return ok
end

return M
