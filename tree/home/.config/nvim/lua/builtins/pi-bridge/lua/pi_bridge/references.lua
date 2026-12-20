local M = {}
local api = vim.api

function M.file(buf)
  if buf and buf > 0 and api.nvim_buf_is_valid(buf) and vim.bo[buf].buftype == "" then
    local path = api.nvim_buf_get_name(buf)
    if path:sub(1, 1) == "/" then
      return path
    end
  end
end

function M.list(location)
  local rows = {}
  local function add(kind, buf, line, extra)
    local path = M.file(buf)
    if not path then
      return
    end
    local row = extra or {}
    row.type, row.path, row.line, row.modified = kind, path, line, vim.bo[buf].modified
    rows[#rows + 1] = row
  end

  local current = api.nvim_get_current_buf()
  if location.selection then
    add("selection", current, location.line, { selection = location.selection })
  end
  add("cursor", current, location.line)

  local jumps, index = unpack(vim.fn.getjumplist())
  local function jump(entry)
    if entry.bufnr ~= current or entry.lnum ~= location.line then
      add("jump", entry.bufnr, entry.lnum)
    end
  end
  -- The jumplist index is zero-based. CTRL-O visits older entries first.
  for i = index, 1, -1 do
    jump(jumps[i])
  end
  for i = index + 1, #jumps do
    jump(jumps[i])
  end

  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    if win ~= api.nvim_get_current_win() then
      add("window", api.nvim_win_get_buf(win), api.nvim_win_get_cursor(win)[1])
    end
  end
  local buffers = vim.fn.getbufinfo({ buflisted = 1 })
  table.sort(buffers, function(a, b)
    if a.lastused == b.lastused then
      if a.bufnr == current or b.bufnr == current then
        return a.bufnr == current and b.bufnr ~= current
      end
      return a.bufnr > b.bufnr
    end
    return a.lastused > b.lastused
  end)
  for _, buffer in ipairs(buffers) do
    add("buffer", buffer.bufnr)
  end
  for _, d in ipairs(vim.diagnostic.get()) do
    add("diagnostic", d.bufnr, d.lnum + 1, {
      code = d.code and tostring(d.code) or nil,
      message = vim.trim(d.message:match("^[^\r\n]*")),
    })
  end
  return rows
end

local function loaded(path)
  local buf = vim.fn.bufnr(path)
  if buf > 0 and api.nvim_buf_is_loaded(buf) and M.file(buf) == path then
    return buf
  end
end

-- Starting midway through a fence can turn its closing delimiter into an opening one.
local function markdown_block(buf, row)
  local node = vim.treesitter.get_node({ bufnr = buf, pos = { row, 0 } })
  while node do
    if node:type() == "fenced_code_block" or node:type() == "pipe_table" then
      local start, _, stop, col = node:range()
      return start, col == 0 and stop or stop + 1
    end
    node = node:parent()
  end
end

function M.preview(arg)
  local buf = loaded(arg.path)
  if not buf then
    return false
  end
  local first = arg.first - 1
  local last = math.min(arg.last, api.nvim_buf_line_count(buf))
  if first >= last then
    error("预览位置超出文件范围", 0)
  end
  if vim.bo[buf].filetype == "markdown" and vim.treesitter.highlighter.active[buf] then
    local start = markdown_block(buf, first)
    local _, stop = markdown_block(buf, last - 1)
    first, last = start or first, stop or last
  end
  if api.nvim_buf_get_offset(buf, last) - api.nvim_buf_get_offset(buf, first) > 1024 * 1024 then
    error("预览范围超过 1 MiB", 0)
  end
  return { lines = api.nvim_buf_get_lines(buf, first, last, true), first = first + 1, filetype = vim.bo[buf].filetype }
end

local function symbol_jobs(pairing, query)
  local jobs = {}
  local buf = api.nvim_get_current_buf()
  local clients = vim.lsp.get_clients()
  if M.file(buf) then
    local uri = vim.uri.from_buf(buf)
    local tick = api.nvim_buf_get_changedtick(buf)
    local doc = pairing.document
    if not doc or doc.buf ~= buf or doc.tick ~= tick or doc.uri ~= uri then
      doc = { buf = buf, tick = tick, uri = uri, results = {} }
      pairing.document = doc
    end
    for _, client in ipairs(clients) do
      if client.attached_buffers[buf] and client:supports_method("textDocument/documentSymbol", buf) then
        jobs[#jobs + 1] = {
          client = client,
          method = "textDocument/documentSymbol",
          params = { textDocument = { uri = uri } },
          buf = buf,
          uri = uri,
          cache = doc.results,
          result = doc.results[client.id],
        }
      end
    end
  end
  if query == "" then
    return jobs
  end
  for _, client in ipairs(clients) do
    if client:supports_method("workspace/symbol") then
      jobs[#jobs + 1] = { client = client, method = "workspace/symbol", params = { query = query }, buf = -1 }
    end
  end
  return jobs
end

local function hover_jobs(symbol)
  local client = vim.lsp.get_client_by_id(symbol.client_id)
  local buf = loaded(vim.uri.to_fname(symbol.uri))
  if not client or client:is_stopped() or not client:supports_method("textDocument/hover", buf) then
    return {}
  end
  local position = symbol.position
  if buf and symbol.workspace then
    -- Workspace ranges can start at "export" rather than the identifier.
    local text = api.nvim_buf_get_lines(buf, position.line, position.line + 1, false)[1]
    if text then
      local start = vim.str_byteindex(text, client.offset_encoding, position.character, false)
      local found = text:find(symbol.name, start + 1, true)
      if found then
        position.character = vim.str_utfindex(text, client.offset_encoding, found - 1, false)
      end
    end
  end
  return {
    {
      client = client,
      method = "textDocument/hover",
      params = { textDocument = { uri = symbol.uri }, position = position },
      buf = buf or -1,
    },
  }
end

local function symbols(jobs)
  local rows, modified = {}, {}
  for _, info in ipairs(vim.fn.getbufinfo({ bufmodified = 1 })) do
    modified[info.name] = true
  end
  local function visit(job, items)
    for _, item in ipairs(items) do
      local location = item.location
      local uri = location and location.uri or job.uri
      local range = item.selectionRange or item.range or (location and location.range)
      if range and uri and uri:match("^file://") then
        local path = vim.uri.to_fname(uri)
        local kind = vim.lsp.protocol.SymbolKind[item.kind]
        local name = item.name
        if kind == "Method" or kind == "Function" then
          name = name:gsub("%(%)$", "")
        end
        rows[#rows + 1] = {
          type = "symbol",
          path = path,
          line = range.start.line + 1,
          modified = modified[path] or false,
          symbol = {
            name = name,
            kind = kind,
            workspace = job.uri == nil,
            client_id = job.client.id,
            uri = uri,
            position = range.start,
          },
        }
      end
      if item.children then
        visit(job, item.children)
      end
    end
  end
  for _, job in ipairs(jobs) do
    if job.result then
      visit(job, job.result)
    end
  end
  return rows
end

-- Each UI request owns a batch. On timeout, keep the replies from responsive clients.
function M.request(pairing, id, operation, arg)
  local search = operation == "symbols"
  local jobs = search and symbol_jobs(pairing, arg) or hover_jobs(arg)
  local remaining = #jobs
  local timer
  local function cancel()
    pairing.references[id] = nil
    if timer and not timer:is_closing() then
      timer:close()
    end
    for _, job in ipairs(jobs) do
      if job.request_id and not job.done then
        pcall(job.client.cancel_request, job.client, job.request_id)
      end
    end
  end
  local function finish()
    if pairing.references[id] ~= cancel then
      return
    end
    cancel()
    local hover = not search and jobs[1] and jobs[1].result
    local result = search and symbols(jobs) or (hover and hover.contents) or false
    pcall(vim.rpcnotify, pairing.channel, "pi_nvim_reference", id, result)
  end
  pairing.references[id] = cancel
  if remaining == 0 then
    return finish()
  end
  timer = vim.defer_fn(finish, 1000)
  for _, job in ipairs(jobs) do
    local function complete(err, result)
      if pairing.references[id] ~= cancel or job.done then
        return
      end
      job.done = true
      if not err and type(result) == "table" then
        job.result = result
        if job.cache then
          job.cache[job.client.id] = result
        end
      end
      remaining = remaining - 1
      if remaining == 0 then
        finish()
      end
    end
    if job.result then
      complete(nil, job.result)
    else
      local ok, sent, request_id = pcall(job.client.request, job.client, job.method, job.params, complete, job.buf)
      job.request_id = request_id
      if pairing.references[id] ~= cancel then
        -- An in-process client can reply or trigger PiDisconnect before request() returns.
        if request_id and not job.done then
          pcall(job.client.cancel_request, job.client, request_id)
        end
        return
      end
      if not ok or not sent then
        complete(true)
      end
    end
  end
end

return M
