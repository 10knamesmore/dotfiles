local M = {}
local groups = {}

vim.api.nvim_create_autocmd("ColorScheme", {
  callback = function()
    groups = {}
  end,
})

local function foreground(group)
  return vim.api.nvim_get_hl(0, { name = group, link = false }).fg
end

local function blend(fg, bg, amount)
  local result = 0
  for _, shift in ipairs({ 16, 8, 0 }) do
    local a = bit.band(bit.rshift(fg, shift), 255)
    local b = bit.band(bit.rshift(bg, shift), 255)
    result = result + bit.lshift(math.floor(a * amount + b * (1 - amount) + 0.5), shift)
  end
  return result
end

function M.group(role, source)
  local group = "CompletionSignature" .. role .. source:gsub("[^%w]", "_")
  if groups[group] then
    return group
  end
  local normal = vim.api.nvim_get_hl(0, { name = "Normal", link = false })
  local fg = foreground(source) or normal.fg or (vim.o.background == "dark" and 0xffffff or 0x000000)
  if role == "Dim" then
    local bg = vim.api.nvim_get_hl(0, { name = "BlinkCmpMenu", link = false }).bg or normal.bg
    fg = blend(fg, bg or (vim.o.background == "dark" and 0x000000 or 0xffffff), 0.68)
  end
  vim.api.nvim_set_hl(0, group, { fg = fg, bold = role == "Name" })
  groups[group] = true
  return group
end

return M
