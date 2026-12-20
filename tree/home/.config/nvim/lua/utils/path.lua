--- 路径工具模块

--- 根目录检测器规范：检测器名 / 文件名模式 / 自定义函数
---@alias PathRootSpec string|string[]|fun(buf:number):string[]

--- 单条根目录检测结果
---@class PathRoot
---@field spec PathRootSpec 命中的检测器规范
---@field paths string[] 检测到的根目录（按长度降序）

local M = {}

--- 按文件名中的连续数字段比较 natural order，不把数字转成 Lua number。
--- 数值相同时，位数更少的数字段优先，例如 `2` 排在 `02` 前面。
---@param a string
---@param b string
---@return boolean is_less `a` 是否应排在 `b` 前面
function M.natural_name_less(a, b)
  local a_lower, b_lower = a:lower(), b:lower()
  local a_index, b_index = 1, 1

  while a_index <= #a_lower and b_index <= #b_lower do
    local a_char, b_char = a_lower:sub(a_index, a_index), b_lower:sub(b_index, b_index)
    local a_is_digit, b_is_digit = a_char:match("%d") ~= nil, b_char:match("%d") ~= nil

    if a_is_digit and b_is_digit then
      local a_digits, b_digits = a_lower:match("%d+", a_index), b_lower:match("%d+", b_index)
      local a_value, b_value = a_digits:match("^0*(%d+)$"), b_digits:match("^0*(%d+)$")

      if #a_value ~= #b_value then
        return #a_value < #b_value
      end
      if a_value ~= b_value then
        return a_value < b_value
      end
      if #a_digits ~= #b_digits then
        return #a_digits < #b_digits
      end

      a_index, b_index = a_index + #a_digits, b_index + #b_digits
    else
      if a_char ~= b_char then
        return a_char < b_char
      end

      a_index, b_index = a_index + 1, b_index + 1
    end
  end

  if #a_lower ~= #b_lower then
    return #a_lower < #b_lower
  end

  return a < b
end

--- 获取指定 buffer 的真实文件路径
---@param buf number buffer 句柄
---@return string|nil
function M.bufpath(buf)
  return M.realpath(vim.api.nvim_buf_get_name(assert(buf)))
end

--- 获取当前工作目录的真实路径
---@return string|nil
function M.cwd()
  return vim.uv.cwd() or vim.fn.getcwd()
end

--- 未保存的新文件还没有 realpath，仍可从父目录查找项目。
---@param path string|nil
---@return string|nil
function M.realpath(path)
  if path == "" or path == nil then
    return nil
  end
  return vim.uv.fs_realpath(path) or path
end

--- 根目录检测器集合
---@type table<string, fun(buf:number, patterns?:string|string[]):string[]>
M.detectors = {}

--- 当前工作目录作为根目录。
---@return string[]
function M.detectors.cwd()
  return { M.cwd() }
end

--- 从挂载的 LSP 客户端读取 workspace folders / root_dir，仅保留包含当前文件的根。
--- `vim.g.root_lsp_ignore` 可列出要忽略的客户端名（如 copilot）。
---@param buf number
---@return string[]
function M.detectors.lsp(buf)
  local bufpath = M.bufpath(buf)
  if not bufpath then
    return {}
  end

  local roots = {} ---@type string[]
  for _, client in ipairs(vim.lsp.get_clients({ bufnr = buf })) do
    if not vim.tbl_contains(vim.g.root_lsp_ignore or {}, client.name) then
      for _, ws in ipairs(client.workspace_folders or {}) do
        roots[#roots + 1] = vim.uri.to_fname(ws.uri)
      end
      if client.root_dir then
        roots[#roots + 1] = client.root_dir
      end
    end
  end

  return vim.tbl_filter(function(path)
    path = M.realpath(path)
    return path ~= nil and vim.fs.relpath(path, bufpath) ~= nil
  end, roots)
end

--- 根据文件名或模式检测根目录
---@param buf number
---@param patterns string[]|string 匹配模式
---@return string[]
function M.detectors.pattern(buf, patterns)
  local path = M.bufpath(buf)
  local pattern = vim.fs.find(patterns, { path = path and vim.fs.dirname(path) or M.cwd(), upward = true })[1]
  return pattern and { vim.fs.dirname(pattern) } or {}
end

--- 解析根目录检测器规范
---@param spec PathRootSpec
---@return fun(buf:number):string[]
function M.resolve(spec)
  if M.detectors[spec] then
    return M.detectors[spec]
  elseif type(spec) == "function" then
    return spec
  end
  return function(buf)
    return M.detectors.pattern(buf, spec)
  end
end

--- 检测所有可能的根目录
---@param opts? { buf?: number, spec?: PathRootSpec[], all?: boolean }
---@return PathRoot[]
function M.detect(opts)
  opts = opts or {}
  opts.spec = opts.spec or vim.g.root_spec
  opts.buf = (opts.buf == nil or opts.buf == 0) and vim.api.nvim_get_current_buf() or opts.buf

  local ret = {} ---@type PathRoot[]
  for _, spec in ipairs(opts.spec) do
    local paths = M.resolve(spec)(opts.buf)
    paths = paths or {}
    paths = type(paths) == "table" and paths or { paths }
    ---@cast paths string[]
    local roots = {} ---@type string[]
    for _, p in ipairs(paths) do
      local pp = M.realpath(p)
      if pp and not vim.tbl_contains(roots, pp) then
        roots[#roots + 1] = pp
      end
    end
    table.sort(roots, function(a, b)
      return #a > #b
    end)
    if #roots > 0 then
      ret[#ret + 1] = { spec = spec, paths = roots }
      if opts.all == false then
        break
      end
    end
  end
  return ret
end

-- 状态栏的项目名和相对路径共用当前 buffer 的根目录。
local cached_buf, cached_root
vim.api.nvim_create_autocmd({ "BufEnter", "BufFilePost", "DirChanged", "LspAttach", "LspDetach" }, {
  group = vim.api.nvim_create_augroup("ProjectRoot", { clear = true }),
  callback = function()
    cached_buf, cached_root = nil, nil
  end,
})

--- 获取当前 buffer 的根目录（优先级：LSP 根目录 > 项目标记 > cwd）。
---@return string
function M.get_root()
  local buf = vim.api.nvim_get_current_buf()
  if cached_buf ~= buf then
    local roots = M.detect({ all = false, buf = buf })
    cached_buf, cached_root = buf, roots[1] and roots[1].paths[1] or M.cwd()
  end
  return cached_root
end

return M
