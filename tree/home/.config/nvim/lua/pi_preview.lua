local M = {}
local api = vim.api
local markdown_buf
local first, last = 1, 1

local function reveal_top()
  -- 表格等装饰可以在切片首行上方插入虚拟行，光标回到第一行时它们默认在窗口外。
  local fill = api.nvim_win_text_height(0, { end_row = 0, end_vcol = 0 }).fill
  vim.fn.winrestview({ topline = 1, topfill = fill })
end

-- 仅供独立的 nvim --embed -u NONE 实例在 UI attach 后调用。
function M.setup()
  local data = vim.fn.stdpath("data")
  vim.opt.runtimepath = { data .. "/site", vim.env.VIMRUNTIME }
  for _, plugin in ipairs({ "tokyonight.nvim", "render-markdown.nvim", "mini.icons", "nvim-treesitter" }) do
    vim.opt.runtimepath:prepend(data .. "/lazy/" .. plugin)
  end
  -- 可选依赖也只从受管目录加载，排除 Lua 默认搜索路径中的当前项目。
  package.path = vim.fn.stdpath("config") .. "/lua/?.lua"
  package.cpath = ""
  vim.opt.packpath = {}
  vim.o.eventignore = "FileType"
  vim.o.modeline = false
  vim.o.swapfile = false
  vim.o.undofile = false
  vim.o.undolevels = -1
  vim.o.termguicolors = true
  vim.o.laststatus = 0
  vim.o.cmdheight = 0
  vim.o.ruler = false
  vim.o.showcmd = false
  vim.o.showmode = false
  vim.o.foldcolumn = "0"
  vim.o.signcolumn = "no"
  vim.opt.fillchars = { eob = " " }
  vim.o.wrap = true
  vim.o.linebreak = true
  vim.o.conceallevel = 2
  vim.o.concealcursor = "nvic"

  -- --noplugin 跳过了 nvim-treesitter 的语言别名（如 typescriptreact → tsx）和查询谓词。
  vim.cmd.runtime("plugin/filetypes.lua")
  vim.cmd.runtime("plugin/query_predicates.lua")
  local colorscheme = require("config.colorscheme")
  colorscheme.apply(vim.tbl_extend("force", colorscheme.opts, {
    cache = false,
    plugins = { all = false, ["render-markdown"] = true },
  }))
  require("mini.icons").setup(require("plugins.ui.core.mini-icons").opts)
  require("render-markdown").setup(vim.tbl_extend("force", require("config.markdown"), {
    on = { render = reveal_top },
    completions = { lsp = { enabled = false } },
    anti_conceal = { enabled = false },
    debounce = 0,
    win_options = {
      conceallevel = { rendered = 2 },
      concealcursor = { rendered = "nvic" },
    },
  }))
  require("render-markdown.core.colors").init()
end

function M.resize()
  local buf = api.nvim_get_current_buf()
  if buf == markdown_buf then
    -- render() 先禁用会隐藏围栏首行的 Tree-sitter 规则，再解析 Mermaid。
    require("render-markdown").render({ buf = buf })
    first, last = require("utils.markdown_mermaid").preview(buf, first, last)
  end
  vim.cmd("redraw!")
end

---start_line、end_line 是切片内从 1 开始的行号，含两端。文件名仅用于推断 filetype。
function M.show(lines, filetype, filename, start_line, end_line)
  if filetype == "" then
    filetype = vim.filetype.match({ filename = filename, contents = lines }) or ""
  end
  -- render-markdown 按 buffer 缓存装饰和计时器，切换条目时复用同一个 Markdown buffer。
  if markdown_buf then
    require("utils.markdown_mermaid").detach(markdown_buf)
  end
  local buf = filetype == "markdown" and markdown_buf or api.nvim_create_buf(false, true)
  local bo = vim.bo[buf]
  bo.readonly = false
  bo.modifiable = true
  api.nvim_buf_clear_namespace(buf, -1, 0, -1)
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  bo.modifiable = false
  bo.readonly = true
  bo.filetype = filetype
  api.nvim_set_current_buf(buf)
  api.nvim_win_set_cursor(0, { 1, 0 })
  if buf ~= markdown_buf and filetype ~= "" then
    local highlighted = pcall(vim.treesitter.start, buf)
    if highlighted and filetype == "markdown" then
      markdown_buf = buf
    end
  end
  bo.bufhidden = buf == markdown_buf and "hide" or "wipe"
  first, last = start_line, end_line
  M.resize()
end

-- nvim_win_text_height 包含折行和虚拟行，且能测量尚未进入 UI 网格的部分。
function M.measure()
  local height = math.max(1, api.nvim_win_text_height(0, {}).all)
  local before = first > 1 and api.nvim_win_text_height(0, { end_row = first - 2 }).all or 0
  local through = last == api.nvim_buf_line_count(0) and height
    or api.nvim_win_text_height(0, { end_row = last - 1 }).all
  -- 代码围栏本身可能完全隐藏，目标落在它上面时定位到相邻的显示行。
  local start = math.min(before + 1, height)
  return { height = height, first = start, last = math.max(start, through) }
end

return M
