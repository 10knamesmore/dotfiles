local block, foreground, path, line = unpack(arg)
local pid = assert(tonumber(foreground))

-- Neovim's terminal UI starts a separate embedded editor process.
local pids = { [pid] = true }
local children = vim.system({ "pgrep", "-P", foreground, "-x", "nvim" }, { text = true }):wait()
for child in children.stdout:gmatch "%d+" do
  pids[tonumber(child)] = true
end

for _, socket in ipairs(vim.fn.serverlist { peer = true }) do
  local editor_pid = tonumber(vim.fs.basename(socket):match "%.(%d+)%.%d+$")
  if pids[editor_pid] then
    local ok, channel = pcall(vim.fn.sockconnect, "pipe", socket, { rpc = true })
    if ok and channel > 0 then
      local opened = vim.rpcrequest(
        channel,
        "nvim_exec_lua",
        [[
        local block, foreground, pid, path, line = ...
        if vim.env.REX_BLOCK ~= block or vim.uv.os_getpid() ~= pid
          or (pid ~= foreground and vim.uv.os_getppid() ~= foreground) then
          return false
        end
        vim.cmd("drop " .. vim.fn.fnameescape(path))
        if type(line) == "number" then
          vim.api.nvim_win_set_cursor(0, { math.min(line, vim.api.nvim_buf_line_count(0)), 0 })
          vim.cmd.normal({ args = { "zv" }, bang = true })
        end
        return true
      ]],
        { block, pid, editor_pid, path, tonumber(line) or vim.NIL }
      )
      vim.fn.chanclose(channel)
      if opened then
        return
      end
    end
  end
end
error "Could not locate the Neovim editor in the adjacent pane."
