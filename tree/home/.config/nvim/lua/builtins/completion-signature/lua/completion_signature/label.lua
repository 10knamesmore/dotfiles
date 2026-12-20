local M = {}

local function one_line(value)
  if type(value) ~= "string" then
    return ""
  end
  return vim.trim((value:gsub("%s*[\r\n]%s*", " "):gsub("\t", " ")))
end

local function is_rust_analyzer(item)
  return item.client_name == "rust-analyzer" or item.client_name == "rust_analyzer"
end

-- rust-analyzer puts the signature in description and import/trait information in detail.
local function rust(ctx, label, name, signature, annotation)
  local code, prefix, suffix, name_pos = label, "", ""
  if ctx.kind == "Function" or ctx.kind == "Method" then
    local declared, identifier = signature:match("%f[%w_]fn%s+()([^%s<(]+)")
    if declared then
      if identifier == name or identifier == "r#" .. name then
        code, name_pos, suffix = signature, declared + #identifier - #name, " {}"
      else
        -- Aliases can have a different spelling from the declaration they complete.
        code = label .. "  " .. signature
      end
    else
      local args = signature:match("%f[%w_]fn%s*()%(")
      if args then
        code = signature:sub(1, args - 1) .. " " .. name .. signature:sub(args)
        name_pos, suffix = args + 1, " {}"
      end
    end
  elseif
    signature ~= ""
    and ctx.item.insertTextFormat ~= vim.lsp.protocol.InsertTextFormat.Snippet
    and (ctx.kind == "Field" or ctx.kind == "Variable" or ctx.kind == "Constant")
  then
    code, prefix, suffix = label .. ": " .. signature, "struct S { ", " }"
  end
  if annotation ~= "" and annotation:sub(1, 1) ~= "(" then
    annotation = "(" .. annotation .. ")"
  end
  return code, annotation, prefix, suffix, name_pos
end

function M.format(ctx)
  local item = ctx.item
  local label = one_line(item.label)
  local name = type(item.filterText) == "string" and item.filterText or label
  if name == "" or not label:find(name, 1, true) then
    name = label
  end
  if name == label and (ctx.kind == "Function" or ctx.kind == "Method") then
    name = label:match("^([^%(]+)%(") or label
  end
  local original = item.label:find(name, 1, true)
  local lang = vim.treesitter.language.get_lang(vim.bo.filetype)
  local detail = one_line(item.detail)
  local details = type(item.labelDetails) == "table" and item.labelDetails or {}
  local description = one_line(details.description)
  local extra = one_line(details.detail)
  local code, note, prefix, suffix, pos, import_hint
  if is_rust_analyzer(item) then
    local hint = extra:match("(%(use [^()]+%))$")
    if hint then
      extra = vim.trim(extra:sub(1, #extra - #hint))
      import_hint = {
        text = hint,
        lang = "rust",
        source = hint:sub(2, -2) .. ";",
        offset = -1, -- `use` starts one byte later in the displayed `(use …)`.
        code_length = #hint - 1,
      }
    end
    code, note, prefix, suffix, pos = rust(ctx, label, name, description ~= "" and description or detail, extra)
  else
    code = ctx.label .. ctx.label_detail
    note = description
    if detail ~= "" and description == "" and extra == "" and item.client_id then
      if detail:find(label, 1, true) then
        code = detail
      else
        note = detail
      end
    end
    prefix, suffix = "", ""
  end

  pos = pos or code:find(name, 1, true)
  return {
    text = note ~= "" and (code .. " " .. note) or code,
    import_hint = import_hint,
    lang = lang,
    source = prefix .. code .. suffix,
    offset = #prefix,
    code_length = #code,
    -- blink's fuzzy indices address the original LSP label; extmarks address the displayed signature.
    original_start = original and original - 1 or 0,
    name_start = (pos or 1) - 1,
    name_length = pos and #name or 0,
  }
end

return M
