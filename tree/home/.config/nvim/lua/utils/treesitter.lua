-- Treesitter 工具模块
-- 提供 treesitter 相关的辅助功能

---@class util.treesitter
local M = {}

--- 检查当前 runtime 能否加载该文件类型的 parser。
---@param ft string
---@return boolean
function M.have(ft)
  local lang = vim.treesitter.language.get_lang(ft)
  return lang ~= nil and vim.treesitter.language.add(lang) == true
end

--- 检查 Treesitter 运行依赖是否齐全。
---@return boolean ok, table<string,boolean> health
function M.check()
  local function have(tool)
    return vim.fn.executable(tool) == 1
  end

  ---@type table<string,boolean>
  local ret = {
    ["tree-sitter (CLI)"] = have("tree-sitter"),
    ["C compiler"] = have(vim.env.CC or "cc"),
    tar = have("tar"),
    curl = have("curl"),
  }
  local ok = true
  for _, v in pairs(ret) do
    ok = ok and v
  end
  return ok, ret
end

--- 检查依赖后执行 Treesitter 构建回调。
---@param cb fun()
function M.build(cb)
  M.ensure_treesitter_cli(function(_, err)
    local health_ok, health = M.check()
    if health_ok then
      return cb()
    else
      local Util = require("utils")
      local lines = { "Unmet requirements for **nvim-treesitter** `main`:" }
      local keys = vim.tbl_keys(health) ---@type string[]
      table.sort(keys)
      for _, k in pairs(keys) do
        lines[#lines + 1] = ("- %s `%s`"):format(health[k] and "✅" or "❌", k)
      end
      vim.list_extend(lines, {
        "",
        "See: [nvim-treesitter requirements](https://github.com/nvim-treesitter/nvim-treesitter/tree/main?tab=readme-ov-file#requirements)",
        "Run `:checkhealth nvim-treesitter` for more information.",
      })
      vim.list_extend(lines, err and { "", err } or {})
      Util.error(lines, { title = "Treesitter" })
    end
  end)
end

--- 确保 `tree-sitter` CLI 可用，必要时尝试通过 Mason 安装。
---@param cb fun(ok:boolean, err?:string)
function M.ensure_treesitter_cli(cb)
  if vim.fn.executable("tree-sitter") == 1 then
    return cb(true)
  end

  -- 尝试用 mason 安装
  if not pcall(require, "mason") then
    return cb(false, "`mason.nvim` is disabled, cannot install tree-sitter CLI automatically.")
  end

  -- 再次检查（可能已经安装了）
  if vim.fn.executable("tree-sitter") == 1 then
    return cb(true)
  end

  local mr = require("mason-registry")
  mr.refresh(function()
    local ok, p = pcall(mr.get_package, "tree-sitter-cli")
    if not ok then
      return cb(false, tostring(p))
    end
    local function check_path()
      if vim.fn.executable("tree-sitter") == 1 then
        return cb(true)
      end
      return cb(false, "Mason installed `tree-sitter-cli`, but `tree-sitter` is missing from PATH.")
    end
    if p:is_installed() then
      return check_path()
    end
    if p:is_installing() then
      return cb(false, "Mason is already installing `tree-sitter-cli`. Retry after installation.")
    end
    require("utils").info("Installing `tree-sitter-cli` with `mason.nvim`...")
    p:install(
      nil,
      vim.schedule_wrap(function(success)
        if not success then
          return cb(false, "Failed to install `tree-sitter-cli` with `mason.nvim`.")
        end
        check_path()
      end)
    )
  end)
end

return M
