local function read_input(prompt)
  local ok, input = pcall(vim.fn.input, { prompt = "(mini.align) " .. prompt .. ": " })
  if ok and input ~= "" then
    return input
  end
end

return {
  "nvim-mini/mini.align",
  version = false,
  event = { "BufReadPost", "BufWritePost", "BufNewFile" },
  opts = {
    mappings = { start = "", start_with_preview = "ga" },
    modifiers = {
      s = function(_, opts)
        local input = read_input("输入要对齐的字符序列")
        if input then
          opts.split_pattern = vim.pesc(input)
        end
      end,
      S = function(_, opts)
        local input = read_input("输入 split Lua pattern")
        if input then
          opts.split_pattern = input
        end
      end,
      j = function(_, opts)
        local next_side = { left = "center", center = "right", right = "none", none = "left" }
        opts.justify_side = next_side[opts.justify_side] or "left"
      end,
      [":"] = function(steps, opts)
        opts.split_pattern = ":"
        opts.justify_side = "right"
        table.insert(steps.pre_justify, require("mini.align").gen_step.trim("both"))
        opts.merge_delimiter = " "
      end,
    },
  },
}
