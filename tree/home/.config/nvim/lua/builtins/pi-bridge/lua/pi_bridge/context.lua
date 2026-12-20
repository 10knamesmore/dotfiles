local M = {}
local api, fn = vim.api, vim.fn
local file = require("pi_bridge.references").file

local function warn(message)
  vim.notify(message, vim.log.levels.WARN, { title = "Pi" })
end

local function focus(pair)
  local block = pair.identity.rex_block
  if not block or block == vim.NIL then
    return warn("配对的 Pi 没有 Rex 窗格")
  end
  vim.system({ "rex", "block", "focus", "-s", block, block }, { text = true }, function(result)
    if result.code ~= 0 then
      vim.schedule(function()
        warn("无法聚焦 Pi：" .. vim.trim(result.stderr))
      end)
    end
  end)
end

local function lines()
  local a, b = fn.line("v"), fn.line(".")
  return math.min(a, b), math.max(a, b)
end

local function buffer(buf)
  local path = file(buf)
  if path then
    return { path = path, modified = vim.bo[buf].modified }
  end
end

local function buffers(send)
  local actions = require("telescope.actions")
  local state = require("telescope.actions.state")
  local make_entry = require("telescope.make_entry").gen_from_buffer({ bufnr_width = #tostring(fn.bufnr("$")) })
  require("telescope.builtin").buffers({
    prompt_title = "Add Buffers to Pi",
    sort_mru = true,
    entry_maker = function(entry)
      if file(entry.bufnr) then
        return make_entry(entry)
      end
    end,
    attach_mappings = function(prompt, map)
      map({ "i", "n" }, "<Tab>", actions.toggle_selection + actions.move_selection_next)
      map({ "i", "n" }, "<Esc>", actions.close)
      actions.select_default:replace(function()
        local selected = state.get_current_picker(prompt):get_multi_selection()
        if #selected == 0 then
          selected = { state.get_selected_entry() }
        end
        actions.close(prompt)
        local items = {}
        for _, entry in ipairs(selected) do
          items[#items + 1] = buffer(entry.bufnr)
        end
        send(items, "没有选中可引用的文件")
      end)
      return true
    end,
  })
end

local function quickfix(all)
  local query = { items = 1, title = 1 }
  local loclist = not all and fn.getwininfo(api.nvim_get_current_win())[1].loclist == 1
  local list = loclist and fn.getloclist(0, query) or fn.getqflist(query)
  local first, last = lines()
  local items = {}
  if all and #list.items > 0 then
    items[1] = ("Quickfix: %s (%d entries)"):format(list.title, #list.items)
    first, last = 1, #list.items
  end
  for i = first, last do
    local entry = list.items[i]
    if entry then
      local ref = buffer(entry.bufnr)
      if ref then
        if entry.lnum > 0 then
          ref.line, ref.column = entry.lnum, entry.col
        end
        ref.note = entry.text
        items[#items + 1] = ref
      elseif entry.text ~= "" then
        items[#items + 1] = entry.text
      end
    end
  end
  return items
end

local function diagnostic(d)
  local ref = buffer(d.bufnr)
  if ref then
    local severity = vim.diagnostic.severity[d.severity]:lower()
    local code = d.code and ("[%s]"):format(d.code) or ""
    ref.line, ref.column = d.lnum + 1, d.col + 1
    ref.note = severity .. code .. "\n" .. d.message
    return ref
  end
end

local function diagnostics()
  local first, last = lines()
  local mode = fn.mode()
  local region
  if mode == "v" or mode == "\22" then
    region = fn.getregionpos(fn.getpos("v"), fn.getpos("."), { type = mode, eol = true })
    last = first + #region - 1
  end
  local function intersects(d)
    -- Diagnostics end at an exclusive byte offset; getregionpos includes the last character.
    local point = d.lnum == d.end_lnum and d.col == d.end_col
    for row = math.max(first - 1, d.lnum), math.min(last - 1, d.end_lnum) do
      local segment = region and region[row - first + 2]
      local left = segment and segment[1][3] - 1 or 0
      local right = segment and segment[2][3] - 1 or math.huge
      if (row > d.lnum or d.col <= right) and (row < d.end_lnum or d.end_col > left or (point and d.col >= left)) then
        return true
      end
    end
    return false
  end
  local matches = vim.tbl_filter(intersects, vim.diagnostic.get(0))
  table.sort(matches, function(a, b)
    return a.lnum < b.lnum or (a.lnum == b.lnum and a.col < b.col)
  end)
  return vim.tbl_map(diagnostic, matches)
end

local function trouble(first, last)
  local items, seen = {}, {}
  for _, entry in ipairs(require("trouble.view").get({ open = true })) do
    local view = entry.view
    if view.win.win == api.nvim_get_current_win() then
      for row = first, last do
        local item = view:at({ row, 0 }).item
        if item and not seen[item] then
          seen[item] = true
          if item.source == "diagnostics" then
            items[#items + 1] = diagnostic(item.item)
          else
            items[#items + 1] = { path = item.filename, line = item.pos[1], column = item.pos[2] + 1, note = item.text }
          end
        end
      end
    end
  end
  return items
end

local function current(location)
  local first, last = lines()
  if vim.bo.filetype == "minifiles" then
    local files = require("mini.files")
    local items = {}
    for row = first, last do
      local entry = files.get_fs_entry(api.nvim_get_current_buf(), row)
      if entry then
        items[#items + 1] = { path = entry.path }
      end
    end
    return items
  elseif vim.bo.buftype == "quickfix" then
    return quickfix(false)
  elseif vim.bo.filetype == "trouble" then
    return trouble(first, last)
  elseif file(api.nvim_get_current_buf()) then
    return { location() }
  end
  return {}
end

local function hunk()
  local buf = api.nvim_get_current_buf()
  local cache = require("gitsigns.cache").cache[buf]
  if not cache then
    return {}
  end
  local change = cache:get_cursor_hunk()
  if not change then
    return {}
  end
  local patch = require("gitsigns.hunks").patch_lines(change, cache:compare_fileformat(), vim.bo.fileformat)
  return { buffer(buf), change.head, table.concat(patch, "\n") }
end

local function git_diff(scope, cwd, send)
  local path = file(api.nvim_get_current_buf())
  if scope == "f" and not path then
    return warn("当前窗口没有文件路径")
  end
  local root = vim.fs.root(path or fn.getcwd(), ".git")
  if not root then
    return warn("当前目录不在 Git 仓库中")
  end
  local args = { "git" }
  if root ~= cwd then
    vim.list_extend(args, { "-C", vim.fs.relpath(cwd, root) or root })
  end
  local name = scope == "f" and vim.fs.relpath(root, path)
  if name and name:find("[:*?%[\\]") then
    table.insert(args, "--literal-pathspecs")
  end
  table.insert(args, "diff")
  if scope == "s" then
    table.insert(args, "--cached")
  elseif scope ~= "u" then
    table.insert(args, "HEAD")
  end
  local check = vim.list_extend(vim.list_slice(args), { "--quiet" })
  if name then
    vim.list_extend(args, { "--", name })
    vim.list_extend(check, { "--", name })
  end
  vim.system(check, { cwd = cwd, text = true }, function(result)
    vim.schedule(function()
      if result.code == 0 then
        return warn("所选范围没有 Git 差异")
      elseif result.code ~= 1 then
        return warn(vim.trim(result.stderr))
      end
      local words = vim.tbl_map(function(arg)
        return arg:find("[^%w_./%-]") and fn.shellescape(arg) or arg
      end, args)
      send({ table.concat(words, " ") })
    end)
  end)
end

function M.setup(get_pair, location)
  local function map(key, desc, action, visual)
    vim.keymap.set(visual and { "n", "x" } or "n", "<leader>a" .. key, function()
      local pair = get_pair()
      if not pair then
        return warn("Pi 未连接，请在 Pi 中执行 /nvim")
      end
      local selected = fn.mode() ~= "n"
      local function send(items, empty)
        if #items == 0 then
          return warn(empty)
        end
        if pair ~= get_pair() or vim.rpcnotify(pair.channel, "pi_nvim_insert", items) == 0 then
          return warn("Pi 配对已变更，请重新添加")
        end
        if selected then
          vim.cmd.normal({ args = { "\27" }, bang = true })
        end
        if key == "a" then
          focus(pair)
        end
      end
      action(send, pair)
    end, { desc = desc })
  end

  local function add_current(send)
    send(current(location), "当前位置没有可引用的文件或条目")
  end
  map("a", "Ask Pi", add_current, true)
  map("s", "Send Reference", add_current, true)
  map("t", "Focus Pi", function(_, pair)
    focus(pair)
  end, true)
  map("f", "File", function(send)
    send({ buffer(api.nvim_get_current_buf()) }, "当前窗口没有文件路径")
  end)
  map("b", "Buffers", buffers)
  map("y", "Yank Text", function(send)
    local text = fn.mode() == "n" and api.nvim_get_current_line()
      or table.concat(fn.getregion(fn.getpos("v"), fn.getpos("."), { type = fn.mode() }), "\n")
    send(text ~= "" and { text } or {}, "没有可添加的文本")
  end, true)
  map("d", "Diagnostics", function(send)
    send(diagnostics(), "当前行或选区没有诊断")
  end, true)
  map("q", "Quickfix", function(send)
    send(quickfix(true), "Quickfix 列表为空")
  end)
  map("gh", "Current Hunk", function(send)
    send(hunk(), "光标处没有 Git 修改块")
  end)
  for scope, desc in pairs({ f = "Current File", s = "Staged", u = "Unstaged", a = "All Changes" }) do
    map("g" .. scope, desc, function(send, pair)
      git_diff(scope, pair.identity.cwd, send)
    end)
  end
end

return M
