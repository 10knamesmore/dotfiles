-- mini.pairs - 自动配对括号/引号
local next_char = [=[[^%w%%'%[".`$]]=]
local open = "^[^\\]" .. next_char

return {
  "echasnovski/mini.pairs",
  event = { "InsertEnter", "CmdlineEnter" },
  opts = {
    modes = { insert = true, command = true, terminal = false },
    mappings = {
      ["("] = { neigh_pattern = open },
      ["["] = { neigh_pattern = open },
      ["{"] = { neigh_pattern = open },
      ['"'] = { neigh_pattern = open },
      ["'"] = { neigh_pattern = "^[^%a\\]" .. next_char },
      ["`"] = { neigh_pattern = open },
    },
  },
}
