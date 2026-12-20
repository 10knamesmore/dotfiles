local M = {}
local api, ts = vim.api, vim.treesitter
local languages = { markdown = "markdown", ["markdown.mdx"] = "markdown", html = "html", typst = "typst" }

local function child_text(buf, node, kind)
  for child in node:iter_children() do
    if child:type() == kind then
      return ts.get_node_text(child, buf)
    end
  end
end

local function label(text)
  return vim.trim(text):gsub("%s+", " "):lower()
end

local function markdown_target(buf, root)
  local references
  return function(node)
    local target = child_text(buf, node, "link_destination")
    if target then
      return target:gsub("\\(%p)", "%1")
    end
    local wiki = ts.get_node_text(node, buf):match("^!%[%[([^]|]+)[^]]*%]%]$")
    if wiki then
      return wiki
    end
    local ref = child_text(buf, node, "link_label")
    ref = ref and ref:sub(2, -2) or child_text(buf, node, "image_description")
    if not ref then
      return
    end
    if not references then
      references = {}
      local query = ts.query.parse("markdown", "(link_reference_definition) @ref")
      for _, def in query:iter_captures(root, buf) do
        local key = label(child_text(buf, def, "link_label"):sub(2, -2))
        references[key] = references[key] or child_text(buf, def, "link_destination")
      end
    end
    return references[label(ref)]
  end
end

local function in_html_example(buf, node)
  local parent = node:parent()
  while parent do
    if parent:type() == "element" then
      local tag = child_text(buf, parent:named_child(0), "tag_name")
      if tag and (tag:lower() == "pre" or tag:lower() == "code") then
        return true
      end
    end
    parent = parent:parent()
  end
end

local function local_path(dir, target)
  if not target then
    return
  end
  target = vim.uri.decode(vim.trim(target):gsub("^<(.*)>$", "%1"):gsub("[#?].*$", ""))
  target = target:gsub("^file://localhost/", "/"):gsub("^file:///", "/")
  if target == "" or target:match("^%a[%w+.-]*:") or target:match("^//") then
    return
  end
  local path = vim.fs.normalize(vim.fs.abspath(target, { cwd = dir }), { plain = true })
  if require("image").supports_file(path) or path:lower():match("%.svg$") then
    return path
  end
end

local function formula(buf, node, block)
  local text = ts.get_node_text(node, buf)
  if block and text:find("\n", 1, true) then
    -- 引用和列表的续行前缀位于公式的字节范围内。
    local lines = vim.split(text, "\n", { plain = true })
    local first = node:start()
    for child in block:iter_children() do
      if child:type() == "block_continuation" then
        local row, col = child:end_()
        local i = row - first + 1
        if i > 1 and lines[i] then
          lines[i] = lines[i]:sub(col + 1)
        end
      end
    end
    text = table.concat(lines, "\n")
  end
  return vim.trim(text)
end

local function collect(buf, first, stop)
  local lang = languages[vim.bo[buf].filetype]
  local parser = ts.get_parser(buf, lang)
  if not parser then
    return {}
  end
  local range = first and { first, stop } or true
  local root = parser:parse(lang == "markdown" and range)[1]:root()
  local resolve = markdown_target(buf, root)
  local file = api.nvim_buf_get_name(buf)
  local dir = file ~= "" and vim.fs.dirname(file) or nil
  local items = {}
  parser:for_each_tree(function(tree, language)
    local name = language:lang()
    local injected = language ~= parser
    if injected and (lang ~= "markdown" or (name ~= "markdown_inline" and name ~= "html")) then
      return
    end
    local tree_root = tree:root()
    if first and (tree_root:start() >= stop or tree_root:end_() < first) then
      return
    end
    local query = ts.query.get(name, "image_document")
    for _, match in query:iter_matches(tree_root, buf, first, stop) do
      local nodes = {}
      for id, captures in pairs(match) do
        nodes[query.captures[id]] = captures[1]
      end
      local node = nodes.image or nodes.math
      local row, col = node:start()
      local last, finish = (nodes.close or node):end_()
      local block
      if injected then
        -- 代码围栏也能注入 HTML 和 Markdown，只有正文和 HTML 块里的注入可展示。
        block = root:named_descendant_for_range(row, col, row, col)
        local kind = block:type()
        if kind ~= "inline" and kind ~= "pipe_table_cell" and kind ~= "html_block" then
          goto continue
        end
      end
      local item = { row = row, col = col, last = last, finish = finish }
      if nodes.math then
        item.lang = name == "typst" and "typst" or "latex"
        item.text = formula(buf, nodes.content or node, nodes.content or block)
        item.fence = nodes.content ~= nil
        local display = item.text:match("^%$%$") or (name == "typst" and item.text:match("^%$%s.*%s%$$"))
        item.inline = row == last and not display
      else
        local target
        if name == "markdown_inline" then
          target = resolve(node)
        elseif name == "typst" then
          target = ts.get_node_text(nodes.path, buf):sub(2, -2)
        elseif not in_html_example(buf, node) then
          target = ts.get_node_text(nodes.path, buf)
        end
        item.path = local_path(dir, target)
      end
      if item.path or item.text then
        items[#items + 1] = item
      end
      ::continue::
    end
  end)
  table.sort(items, function(a, b)
    return a.row < b.row or (a.row == b.row and a.col < b.col)
  end)
  return items
end

local function open(buf, entry)
  if entry and entry.item.text then
    if entry.picture then
      require("image").open({ { png = entry.picture.png, name = "formula.png" } }, 1)
    end
    return
  end
  local sources, index = {}, 1
  for _, item in ipairs(collect(buf)) do
    if item.path then
      sources[#sources + 1] = { path = item.path }
      if entry and entry.item.row == item.row and entry.item.col == item.col then
        index = #sources
      end
    end
  end
  if #sources > 0 then
    require("image").open(sources, index)
  end
end

function M.setup()
  require("image.kitty").when_supported(function(ok)
    if ok then
      require("image.inline").setup(languages, collect, open)
    end
  end)
end

return M
