local api = vim.api
local ns = api.nvim_create_namespace("live_rename")
local M = {}

local function preview(buf, ranges, name)
  api.nvim_buf_clear_namespace(buf, ns, 0, -1)
  if name == "" then
    return
  end
  for _, range in ipairs(ranges) do
    api.nvim_buf_set_extmark(buf, ns, range.start_row, range.start_col, {
      end_col = range.end_col,
      conceal = "",
      virt_text = { { name, "Substitute" } },
      virt_text_pos = "inline",
      -- 同列的 inline 文本按优先级从低到高排列，参数提示用默认值 4096。
      priority = 4097,
    })
  end
end

function M.rename()
  local buf = api.nvim_get_current_buf()
  local win = api.nvim_get_current_win()
  local client = vim.lsp.get_clients({ bufnr = buf, method = "textDocument/rename" })[1]
  local params = vim.lsp.util.make_position_params(win, client.offset_encoding)
  local old_name = vim.fn.expand("<cword>")
  local conceallevel = vim.wo[win][0].conceallevel

  local input = Snacks.input({
    prompt = "Rename",
    default = old_name,
    win = {
      relative = "cursor",
      row = vim.fn.screenrow() > 4 and -4 or 1,
      col = 0,
      width = 24,
      on_close = function()
        api.nvim_buf_clear_namespace(buf, ns, 0, -1)
        if conceallevel < 2 then
          vim.wo[win][0].conceallevel = conceallevel
        end
      end,
    },
  }, function(name)
    if name and name ~= "" and name ~= old_name then
      vim.lsp.buf.rename(name, { name = client.name, bufnr = buf })
    end
  end)

  input:on(
    "WinLeave",
    vim.schedule_wrap(function()
      if input:valid() then
        input:close()
      end
    end),
    { buf = true }
  )

  -- 只在打开输入框时查询一次引用。输入过程中复用原文的字节范围。
  local method = "textDocument/documentHighlight"
  if not client:supports_method(method, buf) then
    method = "textDocument/references"
    if not client:supports_method(method, buf) then
      return
    end
    params = vim.tbl_extend("force", params, { context = { includeDeclaration = true } })
  end
  client:request(method, params, function(_, refs)
    if not input:valid() or not refs then
      return
    end
    local ranges = {}
    for _, ref in ipairs(refs) do
      if not ref.uri or ref.uri == params.textDocument.uri then
        local range = vim.range.lsp(buf, ref.range, client.offset_encoding)
        if range.start_row == range.end_row then
          ranges[#ranges + 1] = range
        end
      end
    end
    if conceallevel < 2 then
      vim.wo[win][0].conceallevel = 2
    end
    local function update()
      preview(buf, ranges, input:text())
    end
    input:on({ "TextChangedI", "TextChanged" }, update, { buf = true })
    update()
  end, buf)
end

return M
