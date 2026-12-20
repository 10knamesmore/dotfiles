local api = vim.api

local watched = setmetatable({}, { __mode = "k" })

local function watch_conflicts(cache, buffer)
  local entry = cache[buffer]
  if not entry or vim.bo[buffer].buftype ~= "" or vim.fn.exists(":GitConflictRefresh") == 0 then
    return
  end
  local repo = entry.git_obj.repo
  if watched[repo] then
    return
  end
  local function refresh()
    for buf, item in pairs(cache) do
      if item.git_obj.repo == repo and vim.bo[buf].buftype == "" then
        api.nvim_buf_call(buf, function()
          vim.cmd.GitConflictRefresh()
        end)
        return
      end
    end
  end
  watched[repo] = true
  repo:on_update(refresh)
  refresh()
end

local function is_diff_window(tab, win, buf)
  return api.nvim_win_is_valid(win)
    and api.nvim_win_get_tabpage(win) == tab
    and api.nvim_win_get_buf(win) == buf
    and vim.wo[win].diff
end

local function toggle_diff(gs, cache)
  local source = api.nvim_get_current_win()
  local tab = api.nvim_get_current_tabpage()
  local diff = vim.w.git_diff
  if diff and is_diff_window(tab, diff.source, diff.buffer) then
    local peers = {}
    for _, peer in ipairs(diff.peers) do
      if is_diff_window(tab, peer.win, peer.buf) then
        if vim.bo[peer.buf].modified then
          vim.notify("Save or discard the edited Git index before closing the diff", vim.log.levels.WARN)
          return
        end
        table.insert(peers, peer.win)
      end
    end
    if #peers == 0 or (source ~= diff.source and not vim.tbl_contains(peers, source)) then
      return
    end
    for _, win in ipairs(peers) do
      api.nvim_win_close(win, false)
    end
    vim.w[diff.source].git_diff = nil
    api.nvim_win_call(diff.source, function()
      vim.cmd.diffoff()
    end)
    return
  end
  if vim.wo.diff or not cache then
    return
  end
  local base
  if not (cache.hunks and cache.hunks[1]) then
    if not (cache.hunks_staged and cache.hunks_staged[1]) then
      vim.notify("No changes to diff", vim.log.levels.INFO)
      return
    end
    base = "HEAD"
  end
  local before = api.nvim_tabpage_list_wins(tab)
  local expected = {}
  if not base and cache.git_obj.has_conflicts then
    expected[cache:get_rev_bufname(":2")] = true
    expected[cache:get_rev_bufname(":3")] = true
  else
    expected[cache:get_rev_bufname(base)] = true
  end
  local session = { source = source, buffer = api.nvim_get_current_buf(), peers = {} }
  gs.diffthis(base, {}, function(err)
    if err then
      vim.notify(tostring(err), vim.log.levels.ERROR)
      return
    end
    if not is_diff_window(tab, source, session.buffer) then
      return
    end
    for _, win in ipairs(api.nvim_tabpage_list_wins(tab)) do
      local buf = api.nvim_win_get_buf(win)
      if not vim.tbl_contains(before, win) and vim.wo[win].diff and expected[api.nvim_buf_get_name(buf)] then
        table.insert(session.peers, { win = win, buf = buf })
      end
    end
    if #session.peers > 0 then
      vim.w[source].git_diff = session
      for _, peer in ipairs(session.peers) do
        vim.w[peer.win].git_diff = session
      end
    end
  end)
end

return {
  "lewis6991/gitsigns.nvim",
  event = { "BufReadPost", "BufNewFile", "BufWritePre" },
  ---@type Gitsigns.Config
  ---@diagnostic disable-next-line: missing-fields
  opts = {
    signs_staged_enable = true,
    signcolumn = false, -- Toggle with `:Gitsigns toggle_signs`
    numhl = true, -- Toggle with `:Gitsigns toggle_numhl`
    linehl = false, -- Toggle with `:Gitsigns toggle_linehl`
    word_diff = false, -- Toggle with `:Gitsigns toggle_word_diff`
    current_line_blame = true,
    current_line_blame_opts = {
      delay = 100,
      ignore_whitespace = true,
    },
    current_line_blame_formatter = function(username, blame)
      return {
        {
          (" %s • %s • %s • <%s>"):format(
            blame.summary,
            os.date("%m-%d-%Y %H:%M:%S", blame.author_time),
            blame.author == username and "You" or blame.author,
            blame.abbrev_sha:sub(1, 7)
          ),
          "Comment",
        },
      }
    end,
    current_line_blame_formatter_nc = function()
      return { { "  Not Committed Yet", "Comment" } }
    end,
    watch_gitdir = {
      follow_files = true,
    },
    on_attach = function(buffer)
      local gs = require("gitsigns")
      local gitsigns_cache = require("gitsigns.cache").cache
      -- Gitsigns 在 on_attach 返回后才创建 cache entry。
      vim.schedule(function()
        watch_conflicts(gitsigns_cache, buffer)
      end)

      local function map(mode, l, r, desc)
        vim.keymap.set(mode, l, r, { buffer = buffer, desc = desc, silent = true })
      end

      --- @param direction 'first'|'last'|'next'|'prev'
      local function nav_hunk_with_staged_fallback(direction)
        local cache = gitsigns_cache[buffer]
        local target = cache and cache.hunks and cache.hunks[1] and "unstaged" or "staged"
        gs.nav_hunk(direction, { target = target })
      end

      map("n", "<leader>gd", function()
        toggle_diff(gs, gitsigns_cache[buffer])
      end, "Diff This")

      map("n", "<leader>gk", function()
        gs.preview_hunk()
      end, "diff line")

      map("n", "]h", function()
        if vim.wo.diff then
          vim.cmd.normal({ "]c", bang = true })
        else
          nav_hunk_with_staged_fallback("next")
        end
      end, "Next Hunk")

      map("n", "[h", function()
        if vim.wo.diff then
          vim.cmd.normal({ "[c", bang = true })
        else
          nav_hunk_with_staged_fallback("prev")
        end
      end, "Prev Hunk")

      map("n", "<leader>ga", gs.stage_hunk, "Stage Hunk")
      map("x", "<leader>ga", function()
        local a, b = vim.fn.line("v"), vim.fn.line(".")
        gs.stage_hunk({ math.min(a, b), math.max(a, b) })
      end, "Stage Selected Lines (including block selections)")

      map("n", "]H", function()
        nav_hunk_with_staged_fallback("last")
      end, "Last Hunk")

      map("n", "[H", function()
        nav_hunk_with_staged_fallback("first")
      end, "First Hunk")
    end,
  },
}
