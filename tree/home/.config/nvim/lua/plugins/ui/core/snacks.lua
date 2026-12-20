-- 定义仪表盘各个部分的配置
--- @type snacks.dashboard.Section
local dashboard_sections = {
  (function()
    local img_w, img_h = 60, 30
    return {
      padding = 2,
      align = "center",
      -- 终端不支持图形协议时整段跳过：否则 img_h 行占位空白照样铺出来，
      -- 顶部就是一片空白且居中偏移全白算。Zellij 被 snacks 标为 supported=false
      -- （image/terminal.lua 的 environments 表），kitty 直连才为 true。
      -- enabled 支持函数且在渲染时才求值，此刻 Snacks 全局已就绪。
      enabled = function()
        return Snacks.image.terminal.env().supported == true
      end,
      -- 预留 img_h 行真实 buffer 行，每行 img_w 个空格。
      -- 配合 conceal + range 让 snacks.image 走 overlay 分支（覆盖现有行），
      -- 避免 virt_lines 导致 dashboard 垂直居中计算偏差。
      text = (string.rep(" ", img_w) .. "\n"):rep(img_h - 1) .. string.rep(" ", img_w),
      render = function(self, pos)
        -- pos[2] 在居中填充之前，图片需要补上左侧空白。
        local col = pos[2] + math.floor((self.opts.width - img_w) / 2)
        if self.header_image then
          self.header_image:close()
        end
        self.header_image = Snacks.image.placement.new(self.buf, vim.fn.stdpath("config") .. "/data/mutsumi.jpg", {
          pos = { pos[1], col },
          range = { pos[1], col, pos[1] + img_h - 1, col + img_w },
          inline = true,
          conceal = true,
          width = img_w,
          height = img_h,
          auto_resize = false,
        })
      end,
    }
  end)(),
  {
    pane = 1,
    icon = " ", -- 图标
    title = "Recent Files", -- 标题
    section = "recent_files", -- 显示最近打开的文件
    indent = 2, -- 缩进
    padding = 1, -- 边距
    gap = 1,
  },
  {
    pane = 1,
    icon = " ",
    title = "Projects", -- 显示项目列表
    section = "projects",
    indent = 2,
    padding = 1,
    gap = 1,
  },
  { section = "keys", gap = 1, padding = 1 }, -- 显示按键绑定，设置间距与边距
  { section = "startup" }, -- 启动状态
}

-- 插件定义与主配置导出
return {
  "folke/snacks.nvim",
  priority = 1000, -- 优先加载
  lazy = false, -- 启动时立即加载插件
  config = function(_, opts)
    -- 显式覆盖带 ; extends 的 Snacks Markdown query，保留 math 围栏。
    vim.treesitter.query.set(
      "markdown",
      "images",
      [[
        (fenced_code_block
          (info_string (language) @lang)
          (#eq? @lang "math")
          (code_fence_content) @image.content
          (#set! injection.language "latex")
          (#set! image.ext "math.tex")
        ) @image
      ]]
    )
    require("snacks").setup(opts)
  end,

  opts = function(_, opts)
    --- lazygit 里按 e（os.edit / os.editAtLine / os.openDirInEditor）的完整命令。
    --- snacks 内建的 os.editPreset = "nvim-remote" 用 --remote-tab，会新开 tab；这里换成：
    --- 先关掉 lazygit 浮窗（utils.lazygit.hide，lazygit 进程留后台），窗口让回打开 lazygit
    --- 之前的位置，再用 --remote-silent（nvim 侧等价 :drop）把文件开进那个窗口。
    --- 行号只能等文件开出来之后单独发，否则会被仍是 terminal-mode 的 lazygit 浮窗吃掉。
    ---@param target string 占位符，{{filename}} 或 {{dir}}
    ---@param line? string 占位符 {{line}}，给了就在文件打开后跳转
    local function lazygit_edit(target, line)
      local commands = {
        -- nvim 侧的引号交给 luaeval 的字符串，免得 shell 再去括一层
        [==[nvim --server "$NVIM" --remote-expr 'luaeval("require([[utils.lazygit]]).hide()")']==],
        'nvim --server "$NVIM" --remote-silent ' .. target,
      }
      if line then
        commands[#commands + 1] = 'nvim --server "$NVIM" --remote-send ":' .. line .. '<CR>"'
      end
      return table.concat(commands, " && ")
    end

    ---@type snacks.Config
    return vim.tbl_deep_extend("force", opts, {
      -- fps 只压低步进下限、不缩短动画时长，调高只是在同样时长里多画帧和
      -- extmark；终端跟不上 180Hz，纯白烧（indent 的 scope/chunk 跟光标跑，受影响最大）。
      animate = { enabled = true, fps = 60 },
      bigfile = {
        enabled = true,
        size = 5 * 1024 * 1024,
        setup = function(ctx)
          -- NoMatchParen 会清空全局 autocmd，仅限制当前 buffer 的搜索时间。
          local b = vim.b[ctx.buf]
          b.matchparen_timeout = 1
          b.matchparen_insert_timeout = 1
          b.completion = false
          b.minianimate_disable = true
          b.minihipatterns_disable = true
          Snacks.util.wo(0, { foldmethod = "manual", statuscolumn = "", conceallevel = 0 })
          vim.schedule(function()
            if vim.api.nvim_buf_is_valid(ctx.buf) and vim.bo[ctx.buf].filetype == "bigfile" then
              vim.bo[ctx.buf].syntax = ctx.ft
            end
          end)
        end,
      },
      dashboard = {
        enabled = true,
        sections = dashboard_sections,
        width = 100,
        preset = {
          keys = {
            { icon = "", key = "g", desc = "LazyGit", action = "<leader>gg" },
            { icon = "", key = "q", desc = "Quit", action = ":qa" },
            {
              icon = "✎",
              key = "s",
              desc = "New Scratch",
              action = function()
                require("snacks").scratch.open()
              end,
            },
            {
              icon = "✎",
              key = "S",
              desc = "Search Scratch",
              action = function()
                require("snacks").scratch.select()
              end,
            },
          },
        },
      }, -- 启用仪表盘功能并加载定义的各部分
      lazygit = {
        win = {
          border = "rounded",
        },
        -- os.edit/editAtLine/openDirInEditor 换成 lazygit_edit 的写法；editPreset 保持
        -- snacks 默认的 "nvim-remote" 不动：editAtLineAndWait（staging 里编辑 patch 文件）
        -- 与 os.edit 的 suspend 判定还靠它。
        config = {
          os = {
            edit = lazygit_edit("{{filename}}"),
            editAtLine = lazygit_edit("{{filename}}", "{{line}}"),
            openDirInEditor = lazygit_edit("{{dir}}"),
          },
        },
      },
      dim = {
        scope = {
          min_size = 10,
          siblings = true,
        },
        animate = {
          duration = {
            step = 15,
            total = 150,
          },
        },
      },
      explorer = { enabled = false, replace_netrw = false }, -- 文件浏览器功能禁用
      image = { enabled = true }, -- Kitty 图形协议渲染（markdown/html 内联图片等）
      input = { enabled = true }, -- 启用输入增强（如 float 弹窗输入）
      profiler = { enabled = false },
      -- 保留 Git、草稿等专用 picker；通用选择菜单交给 Telescope。
      picker = { enabled = true, ui_select = false },
      indent = {
        indent = {
          enabled = true, -- 启用缩进线
        },
        scope = {
          enabled = true, -- 启用作用域缩进高亮
          underline = false, -- 不使用下划线
          config = function(scope)
            if not scope.buf then
              return
            end
            local filetype = vim.bo[scope.buf].filetype
            if
              vim.tbl_contains({ "rust", "javascript", "javascriptreact", "typescript", "typescriptreact" }, filetype)
            then
              scope.treesitter.field_blocks = { "local_declaration", "consequence", "alternative", "body" }
            end
          end,
          hl = { -- 定义每层缩进的高亮组
            "SnacksIndent1",
            "SnacksIndent2",
            "SnacksIndent3",
            "SnacksIndent4",
            "SnacksIndent5",
            "SnacksIndent6",
            "SnacksIndent7",
            "SnacksIndent8",
          },
        },
        chunk = {
          enabled = true, -- 启用块级缩进高亮
          hl = {
            "SnacksIndent1",
            "SnacksIndent2",
            "SnacksIndent3",
            "SnacksIndent4",
            "SnacksIndent5",
            "SnacksIndent6",
            "SnacksIndent7",
            "SnacksIndent8",
          },
          char = {
            corner_top = "╭", -- 块顶部符号
            corner_bottom = "╰", -- 块底部符号
          },
        },
      },
      notifier = { enabled = false }, -- 禁用，交给 noice + nvim-notify 处理
      quickfile = { enabled = true }, -- 启用快速文件访问
      scroll = { enabled = true }, -- 平滑滚动由 snacks 提供
      scratch = {
        enabled = true,
        name = "草稿",
        ft = "markdown",
        win = {
          width = 0.6,
          min_width = 100,
          height = 0.8,
          bo = { buftype = "", buflisted = false, bufhidden = "hide", swapfile = false },
          minimal = false,
          noautocmd = false,
          -- position = "right",
          zindex = 20,
          wo = { winhighlight = "NormalFloat:Normal" },
          footer_keys = true,
          border = "rounded",
          resize = true,
        },
      }, -- 启用 scratch buffer，并命名为“草稿”
      statuscolumn = { enabled = false },
      words = { enabled = false }, -- 单词增强功能禁用
      terminal = {
        win = {
          keys = {
            -- 终端导航辅助（从 core/util.lua 合并）
            nav_h = {
              "<C-h>",
              function(self)
                return self:is_floating() and "<c-h>"
                  or vim.schedule(function()
                    vim.cmd.wincmd("h")
                  end)
              end,
              desc = "Go to Left Window",
              expr = true,
              mode = "t",
            },
            nav_j = {
              "<C-j>",
              function(self)
                return self:is_floating() and "<c-j>"
                  or vim.schedule(function()
                    vim.cmd.wincmd("j")
                  end)
              end,
              desc = "Go to Lower Window",
              expr = true,
              mode = "t",
            },
            nav_k = {
              "<C-k>",
              function(self)
                return self:is_floating() and "<c-k>"
                  or vim.schedule(function()
                    vim.cmd.wincmd("k")
                  end)
              end,
              desc = "Go to Upper Window",
              expr = true,
              mode = "t",
            },
            nav_l = {
              "<C-l>",
              function(self)
                return self:is_floating() and "<c-l>"
                  or vim.schedule(function()
                    vim.cmd.wincmd("l")
                  end)
              end,
              desc = "Go to Right Window",
              expr = true,
              mode = "t",
            },
            hide_slash = { "<C-/>", "hide", desc = "Hide Terminal", mode = { "t", "n" } },
            hide_underscore = { "<c-_>", "hide", desc = "which_key_ignore", mode = { "t", "n" } },
          },
        },
      },
    })
  end,
  keys = function()
    require("snacks").toggle.diagnostics():map("<leader>ud")
    require("snacks").toggle.dim():map("<leader>uD")
    local keys = {
      {
        ".",
        function()
          require("snacks").scratch.open()
        end,
        desc = "Scratch",
      },
      {
        "<leader>s.",
        function()
          Snacks.picker.scratch({ focus = "list" })
        end,
        desc = "Select Scratch Buffer",
      },

      {
        "<leader>gg",
        function()
          -- 经 utils.lazygit 转发：它要记住终端对象，lazygit 里的 e 才能把浮窗藏起来
          require("utils.lazygit").open()
        end,
        desc = "Lazygit (cwd)",
        mode = "n",
      },
      {
        "<leader>gc",
        function()
          require("snacks").picker.git_log()
        end,
        desc = "Git commits",
        mode = "n",
      },
      {
        "<leader>gs",
        function()
          require("snacks").picker.git_status()
        end,
        desc = "Git Status",
        mode = "n",
      },
      {
        "<leader>gS",
        function()
          require("snacks").picker.git_stash()
        end,
        desc = "Git stash",
        mode = "n",
      },
      {
        "<leader>gl",
        function()
          require("snacks").picker.git_log_line()
        end,
        desc = "Git log line",
        mode = "n",
      },
      {
        "<leader>gf",
        function()
          require("snacks").picker.git_log_file()
        end,
        desc = "Git Current File History",
        mode = "n",
      },
      {
        "<leader>gB",
        function()
          require("snacks").gitbrowse()
        end,
        desc = "git open remote",
        mode = "n",
      },

      {
        "<c-/>",
        function()
          require("snacks").terminal(nil, { win = { position = "bottom", height = 0.35 } })
        end,
        desc = "Bottom Terminal",
        mode = { "n", "t" },
      },
      {
        "<c-\\>",
        function()
          -- 显式 win.position=float（snacks/terminal.lua:92 默认 cmd=nil 时 position=bottom）；
          -- env 给独有值避免和 bottom 实例撞缓存 key（源码见 terminal.lua:176 M.tid）
          require("snacks").terminal(nil, {
            win = { position = "float", border = "rounded" },
            env = { SNACKS_TERM_KIND = "float" },
          })
        end,
        desc = "Float Terminal",
        mode = { "n", "t" },
      },
    }
    return keys
  end,
}
