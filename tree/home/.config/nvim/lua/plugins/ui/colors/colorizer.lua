return {
  "catgoose/nvim-colorizer.lua",
  event = { "BufReadPre", "BufNewFile" },
  cmd = { "ColorizerToggle" },
  ---@module "colorizer"
  ---@type colorizer.SetupOptions
  opts = {
    filetypes = { "*", "!bigfile" },
    buftypes = {},
    user_commands = true,
    lazy_load = false,
    options = {
      parsers = {
        names = { enable = false },
        hex = {
          enable = true,
          rgb = true,
          rgba = true,
          rrggbb = true,
          rrggbbaa = false,
          aarrggbb = true, -- JankyBorders 使用 0xAARRGGBB。
        },
        rgb = { enable = false },
        hsl = { enable = false },
        oklch = { enable = false },
        css = false,
        css_fn = false,
        tailwind = { enable = false, lsp = false, update_names = false },
        sass = { enable = false },
      },
      display = { mode = "background" },
      always_update = false,
      hooks = { should_highlight_line = false },
    },
  },
}
