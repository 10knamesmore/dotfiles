local Util = require("utils")

return {
  {
    "folke/lazydev.nvim",
    ft = "lua",
    cmd = "LazyDev",
    opts = {
      library = {
        { path = "${3rd}/luv/library", words = { "vim%.uv" } },
        { path = "snacks.nvim", words = { "Snacks" } },
        { path = "lazy.nvim", words = { "Lazy" } },
        { path = "neominimap.nvim", words = { "Neominimap" } },
      },
    },
  },
  {
    "neovim/nvim-lspconfig",
    event = { "BufReadPost", "BufNewFile", "BufWritePre" },
    dependencies = {
      "mason.nvim",
      { "mason-org/mason-lspconfig.nvim", config = function() end },
    },
    opts_extend = { "servers.*.keys" },
    ---@class PluginLspOpts
    opts = {
      ---@type vim.diagnostic.Opts
      diagnostics = {
        underline = true,
        update_in_insert = false,
        virtual_text = false,
        severity_sort = true,
        signs = {
          text = {
            [vim.diagnostic.severity.ERROR] = Util.icons.diagnostics.Error,
            [vim.diagnostic.severity.WARN] = Util.icons.diagnostics.Warn,
            [vim.diagnostic.severity.HINT] = Util.icons.diagnostics.Hint,
            [vim.diagnostic.severity.INFO] = Util.icons.diagnostics.Info,
          },
        },
      },
      inlay_hints = { enabled = true, exclude = {} },
      codelens = { enabled = true },
      -- 编辑 HTML/Vue/JSX 开标签时实时同步闭标签。
      linked_editing = { enabled = true },
      ---@type table<string, LspServerConfig|boolean>
      servers = {
        ["*"] = {
          capabilities = {
            workspace = { fileOperations = { didRename = true, willRename = true } },
          },
          keys = {
            {
              "<leader>cl",
              function()
                Snacks.picker.lsp_config()
              end,
              desc = "Lsp Info",
            },
            {
              "<leader>cc",
              vim.lsp.codelens.run,
              desc = "Run Codelens",
              mode = { "n", "x" },
              has = "codeLens",
            },
            {
              "<leader>cC",
              function()
                vim.lsp.codelens.enable(true, { bufnr = 0 })
              end,
              desc = "Enable Codelens",
              has = "codeLens",
            },
            {
              "<leader>cr",
              function()
                require("live_rename").rename()
              end,
              desc = "Rename Symbol",
              has = "rename",
            },
            {
              "<leader>cR",
              function()
                Snacks.rename.rename_file()
              end,
              desc = "Rename File",
              has = { "workspace/didRenameFiles", "workspace/willRenameFiles" },
            },
            { "<leader>cA", Util.lsp.action.source, desc = "Source Action", has = "codeAction" },
          },
        },
        stylua = { enabled = false },
        systemd_ls = { enabled = false },
        lua_ls = {
          -- 等优先级取最近标记，使 nvim 的 stylua.toml 优先于 dotfiles 根的 .luarc.json。
          root_markers = { { ".luarc.json", ".luarc.jsonc", "stylua.toml", ".stylua.toml", ".git" } },
          settings = {
            Lua = {
              workspace = { checkThirdParty = false },
              codeLens = { enable = true },
              completion = { callSnippet = "Replace" },
              doc = { privateName = { "^_" } },
              hint = {
                enable = true,
                setType = false,
                paramType = true,
                paramName = "Disable",
                semicolon = "Disable",
                arrayIndex = "Disable",
              },
            },
          },
        },
      },
      ---@type table<string, fun(server:string, opts: vim.lsp.Config):boolean?>
      setup = {},
    },
    ---@param opts PluginLspOpts
    config = vim.schedule_wrap(function(_, opts)
      -- 延迟执行的回调已离开 lazy.nvim 的错误处理范围。
      local ok, err = pcall(function()
        -- setup keymaps
        for server, server_opts in pairs(opts.servers) do
          if type(server_opts) == "table" and server_opts.keys then
            Util.lsp.keymaps.set({ name = server ~= "*" and server or nil }, server_opts.keys)
          end
        end
        vim.api.nvim_create_autocmd("LspDetach", {
          callback = vim.schedule_wrap(function(ev)
            Util.lsp.keymaps.cleanup(ev.buf)
          end),
        })

        if opts.inlay_hints.enabled then
          Snacks.util.lsp.on({ method = "textDocument/inlayHint" }, function(buffer)
            if
              vim.bo[buffer].buftype == "" and not vim.tbl_contains(opts.inlay_hints.exclude, vim.bo[buffer].filetype)
            then
              vim.lsp.inlay_hint.enable(true, { bufnr = buffer })
            end
          end)
        end

        -- linked editing 默认关闭，见 :h lsp-linked_editing_range。
        -- 注意 enable 的 filter 只吃 client_id，没有 bufnr——它是按 client 全局开的。
        if opts.linked_editing.enabled then
          Snacks.util.lsp.on({ method = "textDocument/linkedEditingRange" }, function(_, client)
            vim.lsp.linked_editing_range.enable(true, { client_id = client.id })
          end)
        end

        -- code lens
        if opts.codelens.enabled and vim.lsp.codelens then
          Snacks.util.lsp.on({ method = "textDocument/codeLens" }, function(buffer)
            vim.lsp.codelens.enable(true, { bufnr = buffer })
          end)
        end

        -- diagnostics
        vim.diagnostic.config(vim.deepcopy(opts.diagnostics))

        if opts.servers["*"] then
          vim.lsp.config("*", opts.servers["*"])
        end

        -- BashLS 随已安装的服务启用，ShellCheck 由 nvim-lint 调用。
        vim.lsp.config("bashls", { settings = { bashIde = { shellcheckPath = "" } } })
        local mason_exclude = {} ---@type string[]
        if vim.fn.executable("bacon") == 0 then
          table.insert(mason_exclude, "bacon_ls")
        end

        ---@return boolean? exclude automatic setup
        local function configure(server)
          if server == "*" then
            return false
          end
          local sopts = opts.servers[server]
          sopts = sopts == true and {} or (not sopts) and { enabled = false } or sopts --[[@as LspServerConfig]]

          if sopts.enabled == false then
            mason_exclude[#mason_exclude + 1] = server
            return
          end

          local use_mason = sopts.mason ~= false
          local setup = opts.setup[server] or opts.setup["*"]
          if setup and setup(server, sopts) then
            mason_exclude[#mason_exclude + 1] = server
          else
            vim.lsp.config(server, sopts)
            if not use_mason then
              vim.lsp.enable(server)
            end
          end
          return use_mason
        end

        local install = vim.tbl_filter(configure, vim.tbl_keys(opts.servers))
        -- mason-lspconfig 在 registry 刷新完成后把 server 名解析为包名。
        require("mason-lspconfig").setup({
          ensure_installed = install,
          automatic_enable = { exclude = mason_exclude },
        })
      end)
      if not ok then
        Util.error("nvim-lspconfig 配置失败：\n" .. tostring(err))
      end
    end),
  },

  -- cmdline tools and lsp servers
  {
    "mason-org/mason.nvim",
    cmd = "Mason",
    build = ":MasonUpdate",
    opts_extend = { "ensure_installed" },
    ---@type MasonSettings | {ensure_installed: string[]}
    opts = {
      ensure_installed = {
        "stylua",
        "shfmt",
        vim.fn.has("mac") == 0 and "shellcheck" or nil,
      },
    },
    ---@param opts MasonSettings | {ensure_installed: string[]}
    config = function(_, opts)
      require("mason").setup(opts)
      local mr = require("mason-registry")
      mr.refresh(vim.schedule_wrap(function()
        for _, tool in ipairs(vim.list.unique(opts.ensure_installed)) do
          if mr.has_package(tool) then
            local p = mr.get_package(tool)
            if not p:is_installed() and not p:is_installing() then
              p:install()
            end
          else
            vim.notify("Mason registry: missing " .. tool, vim.log.levels.WARN)
          end
        end
      end))
    end,
  },

  -- neoconf.nvim
  {
    "folke/neoconf.nvim",
    cmd = "Neoconf",
    opts = {},
  },

  -- SchemaStore
  {
    "b0o/SchemaStore.nvim",
    lazy = true,
    version = false,
  },
}
