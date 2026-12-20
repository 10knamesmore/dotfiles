vim.filetype.add({ extension = { mdx = "markdown.mdx" } })

local function markdown_nodes(pattern)
  local root = vim.treesitter.get_parser(0, "markdown"):parse()[1]:root()
  return vim.treesitter.query.parse("markdown", pattern):iter_captures(root, 0)
end

-- Markdown 链接直接打开目标文件，其他位置保留 LSP definition。
local function normalize_markdown_anchor(value)
  value = vim.uri.decode(vim.trim(value)):lower()
  value = value:gsub("`([^`]*)`", "%1")
  value = value:gsub("%[([^%]]-)%]%([^)]-%)", "%1")
  value = value:gsub("[%*_~]", "")
  value = value:gsub("[.,!?;:'\"()]", "")
  value = value:gsub("%s+", "-"):gsub("%-+", "-")
  return value:gsub("^%-+", ""):gsub("%-+$", "")
end

local function find_markdown_anchor(anchor)
  local wanted = normalize_markdown_anchor(anchor:gsub("^#", ""))
  if wanted == "" then
    return
  end

  local seen = {}
  local headings = [[
    (atx_heading heading_content: (inline) @title)
    (setext_heading heading_content: (paragraph) @title)
  ]]
  for _, node in markdown_nodes(headings) do
    local heading = vim.treesitter.get_node_text(node, 0):gsub("%s+#+%s*$", "")
    local slug = normalize_markdown_anchor(heading)
    local duplicate = seen[slug] or 0
    seen[slug] = duplicate + 1
    local candidate = duplicate == 0 and slug or (slug .. "-" .. duplicate)
    if candidate == wanted then
      vim.api.nvim_win_set_cursor(0, { node:start() + 1, 0 })
      vim.cmd("normal! zz")
      return true
    end
  end

  vim.notify("未找到 Markdown 锚点: #" .. anchor:gsub("^#", ""), vim.log.levels.WARN)
  return false
end

local function normalize_reference_label(label)
  return vim.trim(label):gsub("%s+", " "):lower()
end

local function child_text(node, kind)
  for child in node:iter_children() do
    if child:type() == kind then
      return vim.treesitter.get_node_text(child, 0)
    end
  end
end

local function find_reference_target(label)
  local wanted = normalize_reference_label(label)
  for _, node in markdown_nodes("(link_reference_definition) @definition") do
    local reference = child_text(node, "link_label")
    if reference and normalize_reference_label(reference:sub(2, -2)) == wanted then
      return child_text(node, "link_destination")
    end
  end
end

local function markdown_link_at_cursor()
  local row, col = unpack(vim.api.nvim_win_get_cursor(0))
  local parser = vim.treesitter.get_parser(0, "markdown")
  parser:parse({ row - 1, row })
  local range = { row - 1, col, row - 1, col }
  local block = parser:named_node_for_range(range)
  if not block or block:type() ~= "inline" then
    return
  end
  local node = parser:named_node_for_range(range, { ignore_injections = false })
  local reference
  while node do
    local kind = node:type()
    if kind == "code_span" or kind == "fenced_code_block" or kind == "indented_code_block" then
      return
    elseif kind == "inline_link" or kind == "image" then
      local target = child_text(node, "link_destination")
      if target then
        return target
      end
    elseif kind == "full_reference_link" then
      return find_reference_target(child_text(node, "link_label"):sub(2, -2))
    elseif kind == "collapsed_reference_link" or kind == "shortcut_link" then
      reference = child_text(node, "link_text")
    elseif kind == "inline" then
      -- markdown_inline 只将 wiki 链接的内层括号识别为 shortcut_link。
      for first, target, after in vim.api.nvim_get_current_line():gmatch("()%[%[([^%]]-)%]%]()") do
        if first <= col + 1 and col + 1 < after then
          return target:match("^[^|]+")
        end
      end
      if reference then
        return find_reference_target(reference)
      end
    end
    node = node:parent()
  end
end

local function resolve_markdown_target(raw_target)
  local target = vim.trim(raw_target)
  if target == "" then
    return
  end

  if target:sub(1, 1) == "<" then
    target = target:match("^<([^>]*)>") or target
  end

  local path_part, anchor = target:match("^(.-)#(.*)$")
  if path_part == nil then
    path_part = target
  end
  if path_part:sub(1, 1) == "~" then
    path_part = vim.fn.expand(path_part)
  end

  local source = vim.api.nvim_buf_get_name(0)
  if path_part:match("^%a[%w+.-]*:") then
    if path_part:lower():sub(1, 7) ~= "file://" then
      return nil, "external"
    end
    path_part = vim.uri.to_fname(path_part)
  else
    path_part = vim.uri.decode(path_part)
    if path_part == "" then
      path_part = source
    elseif path_part:sub(1, 1) ~= "/" then
      path_part = vim.fs.joinpath(vim.fs.dirname(source), path_part)
    end
  end

  return vim.fs.normalize(path_part), anchor
end

local function goto_markdown_link()
  local raw_target = markdown_link_at_cursor()
  if not raw_target then
    return require("fzf-lua").lsp_definitions()
  end

  local path, anchor = resolve_markdown_target(raw_target)
  if path == nil then
    return require("fzf-lua").lsp_definitions()
  end

  if not vim.uv.fs_stat(path) then
    vim.notify("Markdown 链接目标不存在: " .. path, vim.log.levels.WARN)
    return
  end

  local current = vim.fs.normalize(vim.api.nvim_buf_get_name(0))
  if path ~= current then
    local ok = pcall(vim.cmd, "edit " .. vim.fn.fnameescape(path))
    if not ok then
      vim.notify("无法打开 Markdown 链接目标: " .. path, vim.log.levels.WARN)
      return
    end
  end

  if anchor and anchor ~= "" then
    local line_number = anchor:match("^L(%d+)$")
    if line_number then
      vim.fn.cursor(tonumber(line_number), 1)
      vim.cmd("normal! zz")
    else
      find_markdown_anchor(anchor)
    end
  end
end

local mermaid = require("utils.markdown_mermaid")
local markdown_group = vim.api.nvim_create_augroup("DotfilesMarkdown", {})
vim.api.nvim_create_autocmd("FileType", {
  group = markdown_group,
  callback = function(event)
    local buf = event.buf
    if event.match ~= "markdown" and event.match ~= "markdown.mdx" then
      if vim.b[buf].markdown_bindings then
        vim.keymap.del("n", "gd", { buffer = buf })
        vim.keymap.del("n", "<leader>cm", { buffer = buf })
        mermaid.detach(buf)
        vim.b[buf].markdown_bindings = nil
      end
      return
    end
    vim.b[buf].markdown_bindings = true
    vim.keymap.set("n", "gd", goto_markdown_link, {
      buffer = buf,
      silent = true,
      desc = "Go to Markdown Link or Definition",
    })
    vim.keymap.set("n", "<leader>cm", function()
      local paragraph = require("render-markdown.state").get(buf).paragraph
      paragraph.left_margin = paragraph.left_margin == 0 and 0.5 or 0
      require("render-markdown").render({ buf = buf })
    end, { buffer = buf, desc = "切换 Paragraph Left Margin" })
    mermaid.attach(event)
  end,
})

---@type render.md.UserConfig
local render_md_opt = vim.tbl_extend("force", require("config.markdown"), {
  latex = { enabled = false },
  overrides = {
    filetype = {
      markdown = { code = { disable = { "mermaid", "math" } } },
      ["markdown.mdx"] = { code = { disable = { "mermaid", "math" } } },
    },
  },
  on = {
    render = mermaid.render,
    clear = mermaid.clear,
  },
  anti_conceal = {
    -- normal 模式整页保持渲染（含光标行），只在 insert 等模式下取消渲染光标行
    disabled_modes = { "n" },
    -- Number of lines above cursor to show.
    above = 0,
    -- Number of lines below cursor to show.
    below = 0,
  },
  completions = {
    lsp = {
      enabled = true,
    },
  },
})

return {
  {
    "stevearc/conform.nvim",
    optional = true,
    ---@module "conform"
    ---@type conform.setupOpts
    opts = {
      formatters = {
        ["markdown-toc"] = {
          condition = function(_, ctx)
            for _, line in ipairs(vim.api.nvim_buf_get_lines(ctx.buf, 0, -1, false)) do
              if line:find("<!%-%- toc %-%->") then
                return true
              end
            end
            -- 上游把 condition 标成 fun(...):boolean（不是 boolean?），
            -- 落到函数末尾隐式返回 nil 会触发 missing-return。行为等价。
            return false
          end,
        },
      },
      formatters_by_ft = {
        ["markdown"] = { "prettier", "markdown-toc" },
        ["markdown.mdx"] = { "prettier", "markdown-toc" },
      },
    },
  },
  {
    "mason-org/mason.nvim",
    -- prettier 是上面 formatters_by_ft 里 markdown 链的第一环，必须一起装：
    -- conform 对不可用的 formatter 是静默跳过、其余照跑，换机后只会「排版无声消失」。
    ---@module "mason"
    ---@type MasonSettings | {ensure_installed: string[]}
    opts = { ensure_installed = { "prettier", "markdown-toc" } },
  },
  {
    "neovim/nvim-lspconfig",
    opts = {
      servers = {
        marksman = {},
      },
    },
  },
  {
    "MeanderingProgrammer/render-markdown.nvim",
    opts = render_md_opt,
    ft = { "markdown", "markdown.mdx", "norg", "rmd", "org" },
    config = function(_, opts)
      local render_md = require("render-markdown")
      render_md.setup(opts)
      Snacks.toggle({
        name = "Render Markdown",
        get = render_md.get,
        set = function(enabled)
          render_md.set(enabled)
          if not enabled then
            mermaid.disable()
          end
        end,
      }):map("<leader>um")
    end,
  },
  {
    "nvim-treesitter/nvim-treesitter",
    ---@module "nvim-treesitter"
    ---@type TSConfig | {ensure_installed: string[]}
    opts = {
      ensure_installed = { "latex" },
    },
  },
}
