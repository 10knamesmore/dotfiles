---@type render.md.UserConfig
return {
  render_modes = true,
  code = {
    sign = true,
    width = "block",
    right_pad = 4,
  },
  overrides = {
    filetype = {
      markdown = { code = { disable = { "mermaid" } } },
      ["markdown.mdx"] = { code = { disable = { "mermaid" } } },
    },
  },
  -- stylua: ignore
  callout = {
    note      = { quote_icon = "█" },
    tip       = { quote_icon = "█" },
    important = { quote_icon = "█" },
    warning   = { quote_icon = "█" },
    caution   = { quote_icon = "█" },
    abstract  = { quote_icon = "█" },
    summary   = { quote_icon = "█" },
    tldr      = { quote_icon = "█" },
    info      = { quote_icon = "█" },
    todo      = { quote_icon = "█" },
    hint      = { quote_icon = "█" },
    success   = { quote_icon = "█" },
    check     = { quote_icon = "█" },
    done      = { quote_icon = "█" },
    question  = { quote_icon = "█" },
    help      = { quote_icon = "█" },
    faq       = { quote_icon = "█" },
    attention = { quote_icon = "█" },
    failure   = { quote_icon = "█" },
    fail      = { quote_icon = "█" },
    missing   = { quote_icon = "█" },
    danger    = { quote_icon = "█" },
    error     = { quote_icon = "█" },
    bug       = { quote_icon = "█" },
    example   = { quote_icon = "█" },
    quote     = { quote_icon = "█" },
    cite      = { quote_icon = "█" },
  },
  heading = {
    sign = false,
    position = "inline",
    width = "full",
  },
  checkbox = {
    enabled = true,
    bullet = false,
    left_pad = 0,
    right_pad = 1,
    unchecked = {
      icon = "󰄱 ",
      highlight = "RenderMarkdownUnchecked",
      scope_highlight = nil,
    },
    checked = {
      icon = "󰱒 ",
      highlight = "RenderMarkdownChecked",
      scope_highlight = nil,
    },
    custom = {
      todo = {
        raw = "[-]",
        rendered = "󰥔 ",
        highlight = "RenderMarkdownTodo",
        scope_highlight = nil,
      },
      important = {
        raw = "[~]",
        rendered = "󰓎 ",
        highlight = "DiagnosticWarn",
      },
    },
    scope_priority = nil,
  },
  latex = {
    enabled = true,
    converter = { "utftex", "latex2text" }, -- NOTE: 需要安装 cli 工具
    highlight = "RenderMarkdownMath",
    position = "above",
    top_pad = 0,
    bottom_pad = 1,
  },
  sign = {
    enabled = false,
  },
  paragraph = { left_margin = 0 },
}
