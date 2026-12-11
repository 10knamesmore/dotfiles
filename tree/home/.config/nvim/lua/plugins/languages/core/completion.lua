return {
  "saghen/blink.cmp", -- 插件名称，blink.cmp 是一个补全框架，支持 LSP/snippet 等多种来源

  -- LSP 初始化前注册补全 capabilities，包含 rustaceanvim 启动的 rust-analyzer。
  lazy = false,
  version = "1.*",
  dependencies = { "completion-signature" },

  ---@module 'blink.cmp'
  ---@type blink.cmp.Config
  opts = {
    -- 外观设置
    appearance = {
      -- 使用普通 Nerd Font（normal 更适配非 mono 风格的图标）
      nerd_font_variant = "mono",
      kind_icons = utils.icons.kinds,
    },

    -- 是否启用命令行补全（默认关闭）
    cmdline = { enabled = false },

    -- 补全逻辑相关设置
    completion = {
      keyword = {
        range = "prefix", -- 只匹配光标前
      },

      accept = {
        auto_brackets = {
          enabled = true,
          kind_resolution = {
            blocked_filetypes = {},
          },
        }, -- 自动接受时是否添加括号
      },

      list = {
        selection = {
          preselect = true, -- 自动预选第一项
          auto_insert = function(ctx)
            -- 预览会改写正文，类型提示随之变化时会移动候选框。
            return not vim.lsp.inlay_hint.is_enabled({ bufnr = ctx.bufnr })
          end,
        },
      },

      menu = {
        auto_show = true, -- 自动显示补全菜单
        winblend = 5,
        draw = {
          align_to = "signature",
          cursorline_priority = 0,
          columns = {
            { "kind_icon" },
            { "signature", "import_hint", overlap_components = true },
            { "kind" },
          },
          components = {
            signature = {
              width = { fill = true },
              text = function(ctx)
                -- 给图标、kind 和窗口边框留出空间。
                return require("completion_signature").text(ctx, math.max(1, math.min(120, vim.o.columns - 22)))
              end,
              highlight = function(ctx)
                return require("completion_signature").highlight(ctx)
              end,
            },
            import_hint = {
              text = function(ctx)
                return require("completion_signature").import_text(ctx)
              end,
              highlight = function(ctx)
                return require("completion_signature").import_highlight(ctx)
              end,
            },

            source_name = {
              width = { max = 30 },
              text = function(ctx)
                if ctx.item.client_name then
                  local client_name = ctx.item.client_name
                  if client_name == "rust-analyzer" then
                    return "RA"
                  end

                  return client_name
                else
                  return ctx.source_name
                end
              end,
              highlight = "BlinkCmpSource",
            },
          },
        },
        border = "rounded",
        scrollbar = false,
        max_height = 20,
      },

      documentation = {
        auto_show = true, -- 自动显示补全项的文档说明
        auto_show_delay_ms = 20,
        draw = function(opts)
          if opts.item and opts.item.documentation and opts.item.documentation.value then
            local out = require("pretty_hover.parser").parse(opts.item.documentation.value)
            opts.item.documentation.value = out:string()
          end

          opts.default_implementation(opts)
        end,
        window = { border = "rounded" },
      },

      ghost_text = {
        show_with_menu = true, -- 在补全菜单显示时显示 ghost text（预测性补全文本）
      },
    },

    -- 模糊匹配设置
    fuzzy = {
      -- 优先使用 Rust 实现的算法，若失败则警告
      implementation = "rust",

      sorts = {
        -- 自定义排序函数：将以 "_" 开头的补全项排到后面
        function(a, b)
          local a_is_underscore = a.label:sub(1, 1) == "_"
          local b_is_underscore = b.label:sub(1, 1) == "_"
          if a_is_underscore ~= b_is_underscore then
            return not a_is_underscore
          end
        end,
        -- 然后按分数和排序文本排序
        "score",
        "sort_text",
      },
    },

    -- 键位映射设置
    keymap = {
      preset = "none", -- 不使用预设，完全自定义
      ["<Up>"] = { "select_prev", "fallback" }, -- 向上选择补全项
      ["<Down>"] = { "select_next", "fallback" }, -- 向下选择补全项
      ["<Tab>"] = { "select_next", "fallback" }, -- Tab 选择下一个
      ["<S-Tab>"] = { "select_prev", "fallback" }, -- Shift-Tab 选择上一个
      ["<Cr>"] = { "accept", "fallback" }, -- 回车接受当前项
      ["<C-c>"] = { "cancel", "fallback" }, -- Ctrl-c 关闭补全菜单

      ["<C-d>"] = { "scroll_documentation_down" }, -- 向下滚动文档
      ["<C-u>"] = { "scroll_documentation_up" }, -- 向上滚动文档
    },

    -- 默认启用的补全来源，其他配置中可通过 opts_extend 扩展此表
    sources = {
      default = { "lsp", "snippets", "buffer", "path", "omni" },
    },

    snippets = { preset = "default" },

    -- 启用函数参数签名提示
    signature = { enabled = true },
  },

  -- 使用 opts_extend 实现源列表的扩展合并，而非覆盖
  opts_extend = { "sources.default" },
}
