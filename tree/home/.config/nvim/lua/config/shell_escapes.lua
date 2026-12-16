-- 注入只能截取原文。Shell 去掉反斜杠时，单独解析还原后的参数，再映回原文。
local M = {}
local api, ts = vim.api, vim.treesitter
local namespace = api.nvim_create_namespace("shell-escapes")
local by_tree = setmetatable({}, { __mode = "k" })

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
  local cache = by_tree[tree]
  if cache and cache[node:id()] then
    return true
  end
  local raw = ts.get_node_text(node, buf, { metadata = { range = part.content } })
  local text, positions = unquote(raw, part)
  if text == raw then
    return false
  end
  local parser = ts.get_string_parser(text, part.language)
  parser:parse(true)
  local marks = {}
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
        marks[#marks + 1] = { first[1], first[2], last[1], last[2], "@" .. name .. "." .. lang:lang() }
      end
    end
  end)
  by_tree[tree] = cache or {}
  by_tree[tree][node:id()] = marks
  return true
end

function M.setup()
  api.nvim_set_decoration_provider(namespace, {
    on_win = function(_, _, buf, top, bottom)
      if not next(by_tree) then
        return false
      end
      local highlighter = ts.highlighter.active[buf]
      if not highlighter then
        return false
      end
      highlighter.tree:for_each_tree(function(tree)
        for _, marks in pairs(by_tree[tree] or {}) do
          for _, mark in ipairs(marks) do
            if mark[1] < bottom and mark[3] >= top then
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
      end)
    end,
  })
end

return M
