local source, path, line = unpack(arg)
local base = vim.env[vim.uv.os_uname().sysname == "Darwin" and "TMPDIR" or "XDG_RUNTIME_DIR"]
local directory = vim.fs.joinpath(base, "pi-nvim")

local function open(record, paired, foreground)
  local ok, channel = pcall(vim.fn.sockconnect, "pipe", record.socket, { rpc = true })
  if not ok or channel <= 0 then
    return false
  end
  local opened = vim.rpcrequest(
    channel,
    "nvim_exec_lua",
    [[
      local foreground, instance, block, source, paired, path, line = ...
      if not paired and vim.uv.os_getpid() ~= foreground and vim.uv.os_getppid() ~= foreground then
        return false
      end
      return require("pi_bridge").open_file(instance, block, source, paired, path, line)
    ]],
    { foreground or vim.NIL, record.instance_id, record.rex_block, source, paired, path, tonumber(line) or vim.NIL }
  )
  vim.fn.chanclose(channel)
  if opened then
    io.write(vim.json.encode({ block = record.rex_block }))
  end
  return opened
end

local available = {}
for name in vim.fs.dir(directory) do
  if name:match("%.json$") then
    local ok, lines = pcall(vim.fn.readfile, vim.fs.joinpath(directory, name))
    if ok then
      local record = vim.json.decode(table.concat(lines))
      if record.paired_rex_block == source then
        if open(record, true) then
          return
        end
      elseif record.paired_rex_block == vim.NIL and type(record.rex_block) == "string" then
        local block = record.rex_block
        available[block] = available[block] or {}
        table.insert(available[block], record)
      end
    end
  end
end

for i = 4, #arg, 2 do
  for _, record in ipairs(available[arg[i]] or {}) do
    if open(record, false, tonumber(arg[i + 1])) then
      return
    end
  end
end
