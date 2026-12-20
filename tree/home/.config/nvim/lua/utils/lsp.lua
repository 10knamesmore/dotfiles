-- LSP 工具模块
-- 提供 LSP 相关的辅助功能

--- LSP server 配置项（`opts.servers` 的值类型），在 vim.lsp.Config 基础上加本配置自用字段
---@class LspServerConfig: vim.lsp.Config
---@field enabled? boolean 设为 false 时禁用该 server
---@field mason? boolean 设为 false 时不交给 mason 安装
---@field keys? LspKeysSpec[] 附着到该 server buffer 的按键

--- LSP 按键声明（lazy.nvim keys 规范 + LSP 过滤字段）
---@class LspKeysSpec: LazyKeysSpec
---@field has? string|string[] 要求客户端支持的 LSP method（无 `/` 时自动补 textDocument/ 前缀）
---@field enabled? boolean|fun():boolean 动态开关

--- Keys.resolve 之后的 LSP 按键对象
---@class LspKeys: LazyKeys
---@field has? string|string[]
---@field enabled? boolean|fun():boolean

---@class util.lsp
local M = {}

--- 代码操作快捷方式
--- 用法: Util.lsp.action.source() 执行 source action
--- 用法: Util.lsp.action["source.organizeImports"]() 组织导入
M.action = setmetatable({}, {
  __index = function(_, action)
    return function()
      vim.lsp.buf.code_action({
        apply = true,
        context = {
          only = { action },
          diagnostics = {},
        },
      })
    end
  end,
})

--- 执行工作区级 LSP 命令，可选通过 Trouble 打开结果。
---@param name string
---@param opts {command: string, arguments?: any[]|fun(client:vim.lsp.Client):any[], open?: boolean, on_success?: function}
function M.execute(name, opts)
  local client = vim.lsp.get_clients({ bufnr = 0, name = name })[1]
  if not client then
    return vim.notify(name .. " is not attached", vim.log.levels.WARN)
  end
  local win = vim.api.nvim_get_current_win()
  local buf = vim.api.nvim_get_current_buf()
  local args = type(opts.arguments) == "function" and opts.arguments(client) or opts.arguments
  client:request("workspace/executeCommand", { command = opts.command, arguments = args }, function(err, result)
    if err then
      return vim.notify(err.message, vim.log.levels.ERROR)
    end
    if opts.on_success then
      opts.on_success(result)
    elseif opts.open and vim.api.nvim_get_current_win() == win and vim.api.nvim_get_current_buf() == buf then
      if not result or #result == 0 then
        return vim.notify("No locations found")
      end
      vim.fn.setloclist(0, {}, " ", {
        title = opts.command,
        items = vim.lsp.util.locations_to_items(result, client.offset_encoding),
      })
      require("trouble").open("loclist")
    end
  end, 0)
end

--- LSP keymaps 管理
M.keymaps = {}

local mappings = {}

function M.keymaps.cleanup(buf)
  if not vim.api.nvim_buf_is_loaded(buf) then
    return
  end
  vim.api.nvim_buf_call(buf, function()
    for _, map in ipairs(mappings) do
      local keys = map.keys
      local current = vim.fn.maparg(keys.lhs, keys.mode, false, true)
      if current.buffer == 1 and current.callback == keys.rhs then
        local supported = vim.iter(map.filters):any(function(filter)
          return #vim.lsp.get_clients(vim.tbl_extend("force", filter, { bufnr = buf })) > 0
        end)
        if not supported then
          vim.keymap.del(keys.mode, keys.lhs, { buffer = buf })
        end
      end
    end
  end)
end

--- 为满足过滤条件的 LSP 客户端批量注册按键。
---@param filter vim.lsp.get_clients.Filter
---@param spec LspKeysSpec[]
function M.keymaps.set(filter, spec)
  local Keys = require("lazy.core.handler.keys")
  for _, keys in pairs(Keys.resolve(spec)) do
    ---@cast keys LspKeys
    local filters = {} ---@type vim.lsp.get_clients.Filter[]
    if keys.has then
      local methods = type(keys.has) == "string" and { keys.has } or keys.has --[[@as string[] ]]
      for _, method in ipairs(methods) do
        method = method:find("/") and method or ("textDocument/" .. method)
        filters[#filters + 1] = vim.tbl_extend("force", vim.deepcopy(filter), { method = method })
      end
    else
      filters[#filters + 1] = filter
    end

    table.insert(mappings, { keys = keys, filters = filters })
    for _, f in ipairs(filters) do
      local opts = Keys.opts(keys)
      ---@cast opts snacks.keymap.set.Opts
      opts.lsp = f
      opts.enabled = keys.enabled
      Snacks.keymap.set(keys.mode or "n", keys.lhs, keys.rhs, opts)
    end
  end
end

return M
