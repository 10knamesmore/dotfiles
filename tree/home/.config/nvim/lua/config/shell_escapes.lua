-- 注入只能截取原文。Shell 去掉反斜杠时，单独解析还原后的参数，再映回原文。
local M = {}
local api, ts = vim.api, vim.treesitter
local namespace = api.nvim_create_namespace("shell-escapes")
local by_buf = {}

local function unquote(text, part)
  local row, col = part.content[1], part.content[2]
  local bytes, positions = {}, { [0] = { row, col } }
  local i = 1
  while i <= #text do
    local ch = text:sub(i, i)
    local next_ch = text:sub(i + 1, i + 1)
    local escape = ch == "\\" and next_ch ~= "" and (part.quoting == "bare" or next_ch:find('["\\$`\n]'))
    if escape then
      i, col, ch = i + 1, col + 1, next_ch
    end
    if ch == "\n" then
      row, col = row + 1, 0
    else
      col = col + 1
    end
    if not (escape and ch == "\n") then
      bytes[#bytes + 1] = ch
    end
    positions[#bytes] = { row, col }
    i = i + 1
  end
  return table.concat(bytes), positions
end

function M.highlight(node, buf, part)
  local tree = node:tree()
  local trees = by_buf[buf]
  local cache = trees and trees[tree]
  if cache and cache.seen[node:id()] then
    return true
  end
  local raw = ts.get_node_text(node, buf, { metadata = { range = part.content } })
  if not raw:find(part.quoting == "bare" and "\\." or '\\["\\$`\n]') then
    return false
  end
  local text, positions = unquote(raw, part)
  local parser = ts.get_string_parser(text, part.language)
  parser:parse(true)
  if not cache then
    by_buf[buf] = trees or setmetatable({}, { __mode = "k" })
    cache = { rows = {}, seen = {} }
    by_buf[buf][tree] = cache
  end
  cache.seen[node:id()] = true
  parser:for_each_tree(function(inner, lang)
    local query = ts.query.get(lang:lang(), "highlights")
    if not query then
      return
    end
    for id, capture, meta in query:iter_captures(inner:root(), text) do
      local name = query.captures[id]
      if name:sub(1, 1) ~= "_" then
        local range = ts.get_range(capture, text, meta[id])
        local first, last = positions[range[3]], positions[range[6]]
        local mark = { first[1], first[2], last[1], last[2], "@" .. name .. "." .. lang:lang() }
        for row = first[1], last[1] do
          cache.rows[row] = cache.rows[row] or {}
          table.insert(cache.rows[row], mark)
        end
      end
    end
  end)
  return true
end

local function draw(buf, marks, row, top)
  for _, mark in ipairs(marks) do
    if row == math.max(top, mark[1]) then
      api.nvim_buf_set_extmark(buf, namespace, mark[1], mark[2], {
        end_row = mark[3],
        end_col = mark[4],
        hl_group = mark[5],
        priority = vim.hl.priorities.treesitter + 1,
        ephemeral = true,
      })
    end
  end
end

function M.setup()
  api.nvim_create_autocmd("BufUnload", {
    group = api.nvim_create_augroup("shell_escapes", { clear = true }),
    callback = function(ev)
      by_buf[ev.buf] = nil
    end,
  })
  api.nvim_set_decoration_provider(namespace, {
    on_win = function(_, _, buf, top, bottom)
      local trees = by_buf[buf]
      if not trees or not next(trees) then
        return false
      end
      local highlighter = ts.highlighter.active[buf]
      if not highlighter then
        return false
      end
      local live
      for tree, cache in pairs(trees) do
        for row = top, bottom - 1 do
          local marks = cache.rows[row]
          if marks and not live then
            live = {}
            highlighter.tree:for_each_tree(function(current)
              live[current] = true
            end)
          end
          if marks and live[tree] then
            draw(buf, marks, row, top)
          end
        end
      end
    end,
  })
end

return M
