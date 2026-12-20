local label_format = require("completion_signature.label")
local colors = require("completion_signature.colors")
local labels = setmetatable({}, { __mode = "k" })
local M = {}

local function truncate(text, width)
  if vim.api.nvim_strwidth(text) <= width then
    return text, #text
  end
  -- \%<Nv leaves room for the ellipsis in display cells, including wide identifiers.
  local prefix = vim.fn.matchstr(text, ("^.*\\%%<%dv"):format(width + 1))
  return prefix .. "…", #prefix
end

function M.text(ctx, width)
  local label = labels[ctx.item] or label_format.format(ctx)
  labels[ctx.item] = label
  local hint = label.import_hint
  local reserved = hint and math.min(vim.api.nvim_strwidth(hint.text), math.floor(width / 3)) or 0
  local gap = reserved > 0 and " " or ""
  local text, visible = truncate(label.text, width - #gap - reserved)
  ctx.signature_visible_bytes = visible
  ctx.import_width = reserved > 0 and width - #gap - vim.api.nvim_strwidth(text) or nil
  return text .. gap
end

function M.import_text(ctx)
  if not ctx.import_width then
    return ""
  end
  local text, visible = truncate(labels[ctx.item].import_hint.text, ctx.import_width)
  ctx.import_visible_bytes = visible
  return text
end

local function captures(label)
  local spans = {}
  if not label.lang or not vim.treesitter.language.add(label.lang) then
    return spans
  end
  local query = vim.treesitter.query.get(label.lang, "highlights")
  if not query then
    return spans
  end
  local parser = vim.treesitter.get_string_parser(label.source, label.lang)
  local root = parser:parse()[1]:root()
  for id, node, metadata in query:iter_captures(root, label.source) do
    local capture = query.captures[id]
    if capture ~= "spell" and capture ~= "nospell" and capture:sub(1, 1) ~= "_" then
      local range = vim.treesitter.get_range(node, label.source, metadata[id])
      local first = math.max(0, range[3] - label.offset)
      local last = math.min(label.code_length, range[6] - label.offset)
      if last > first then
        spans[#spans + 1] = { first, last, capture = "@" .. capture .. "." .. label.lang }
      end
    end
  end
  return spans
end

local function syntax_highlights(label, visible, role)
  local spans = { { 0, visible, group = colors.group(role, "BlinkCmpLabel"), priority = 10 } }
  if label.name_length == label.code_length then
    return spans
  end
  label.captures = label.captures or captures(label)
  for _, span in ipairs(label.captures) do
    local first, last = span[1], math.min(span[2], visible)
    if first < last then
      spans[#spans + 1] = { first, last, group = colors.group(role, span.capture), priority = 100 }
    end
  end
  return spans
end

function M.import_highlight(ctx)
  return syntax_highlights(labels[ctx.item].import_hint, ctx.import_visible_bytes, "Import")
end

function M.highlight(ctx)
  local label = labels[ctx.item]
  local visible = ctx.signature_visible_bytes
  local spans = syntax_highlights(label, visible, "Dim")
  local function add(first, last, group, priority)
    last = math.min(last, visible)
    if first < last then
      spans[#spans + 1] = { first, last, group = group, priority = priority }
    end
  end
  local start = label.name_start
  add(start, start + label.name_length, colors.group("Name", ctx.kind_hl ~= "" and ctx.kind_hl or "Normal"), 200)
  for _, idx in ipairs(ctx.label_matched_indices) do
    local col = idx - label.original_start
    if col >= 0 and col < label.name_length then
      local first = start + col
      add(
        first + vim.str_utf_start(label.text, first + 1),
        first + vim.str_utf_end(label.text, first + 1) + 1,
        colors.group("Match", "BlinkCmpLabelMatch"),
        300
      )
    end
  end
  if ctx.deprecated then
    add(0, visible, "DiagnosticDeprecated", 310)
  end
  return spans
end

return M
