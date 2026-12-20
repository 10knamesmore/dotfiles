local function project(buf)
  local node = vim.fs.root(buf, { { "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock" } })
  if vim.bo[buf].filetype ~= "vue" and vim.fn.executable("deno") == 1 then
    local deno = vim.fs.root(buf, { { "deno.json", "deno.jsonc", "deno.lock" } })
    -- 同一目录有两种 lock 时，显式 Deno 配置优先，否则沿用 Node。
    if
      deno
      and (
        not node
        or #deno > #node
        or (deno == node and (vim.uv.fs_stat(deno .. "/deno.json") or vim.uv.fs_stat(deno .. "/deno.jsonc")))
      )
    then
      return "denols", deno
    end
  end
  return "vtsls", node or vim.fs.root(buf, ".git") or vim.fn.getcwd()
end

local function root_for(server)
  return function(buf, on_dir)
    local name, root = project(buf)
    if name == server then
      on_dir(root)
    end
  end
end

local keyword_space = {}
for kw in
  ([[const let var function class interface type enum namespace declare abstract
  readonly static public private protected export import new extends implements in of as
  satisfies keyof typeof instanceof async await yield return throw case delete void
  if else do while for switch catch try finally]]):gmatch("%S+")
do
  keyword_space[kw] = true
end

-- resolve 可能重建 textEdit。在 Blink 应用最终编辑时把空格一起插入。
local function execute(source, ctx, item, callback, apply)
  local edit = item.textEdit
  if
    ctx.bufnr == vim.api.nvim_get_current_buf()
    and vim.api.nvim_get_mode().mode:find("^i")
    and item.kind == vim.lsp.protocol.CompletionItemKind.Keyword
    and keyword_space[item.label]
    and edit.newText == item.label
  then
    local client = vim.lsp.get_client_by_id(item.client_id)
    local pos = edit.range["end"]
    local row, col = unpack(vim.api.nvim_win_get_cursor(0))
    if
      client
      and client.name == "vtsls"
      and pos.line == row - 1
      and edit.range.start.character <= col
      and pos.character >= col
      and not vim.api.nvim_get_current_line():sub(pos.character + 1, pos.character + 1):match("%s")
    then
      edit.newText = item.label .. " "
    end
  end
  return source:execute(ctx, item, callback, apply)
end

return {
  {
    "saghen/blink.cmp",
    optional = true,
    opts = { sources = { providers = { lsp = { override = { execute = execute } } } } },
  },
  -- correctly setup lspconfig
  {
    "neovim/nvim-lspconfig",
    opts = {
      -- make sure mason installs the server
      servers = {
        denols = {
          mason = false,
          root_dir = root_for("denols"),
        },
        ts_ls = {
          enabled = false,
        },
        vtsls = {
          root_dir = root_for("vtsls"),
          -- explicitly add default filetypes, so that we can extend
          -- them in related extras
          filetypes = {
            "javascript",
            "javascriptreact",
            "javascript.jsx",
            "typescript",
            "typescriptreact",
            "typescript.tsx",
          },
          settings = {
            complete_function_calls = true,
            vtsls = {
              enableMoveToFileCodeAction = true,
              autoUseWorkspaceTsdk = true,
              experimental = {
                maxInlayHintLength = 30,
                completion = {
                  enableServerSideFuzzyMatch = true,
                },
              },
            },
            typescript = {
              updateImportsOnFileMove = { enabled = "always" },
              suggest = {
                completeFunctionCalls = true,
              },
              inlayHints = {
                enumMemberValues = { enabled = true },
                functionLikeReturnTypes = { enabled = true },
                parameterNames = { enabled = "literals" },
                parameterTypes = { enabled = true },
                propertyDeclarationTypes = { enabled = true },
                variableTypes = { enabled = true },
              },
            },
          },
          keys = {
            {
              "gD",
              function()
                utils.lsp.execute("vtsls", {
                  command = "typescript.goToSourceDefinition",
                  arguments = function(client)
                    local params = vim.lsp.util.make_position_params(0, client.offset_encoding)
                    return { params.textDocument.uri, params.position }
                  end,
                  open = true,
                })
              end,
              desc = "Goto Source Definition",
            },
            {
              "gR",
              function()
                utils.lsp.execute("vtsls", {
                  command = "typescript.findAllFileReferences",
                  arguments = { vim.uri.from_buf(0) },
                  open = true,
                })
              end,
              desc = "File References",
            },
            {
              "<leader>co",
              utils.lsp.action["source.organizeImports"],
              desc = "Organize Imports",
            },
            {
              "<leader>cM",
              utils.lsp.action["source.addMissingImports.ts"],
              desc = "Add missing imports",
            },
            {
              "<leader>cu",
              utils.lsp.action["source.removeUnused.ts"],
              desc = "Remove unused imports",
            },
            {
              "<leader>cD",
              utils.lsp.action["source.fixAll.ts"],
              desc = "Fix all diagnostics",
            },
            {
              "<leader>cV",
              function()
                utils.lsp.execute("vtsls", { command = "typescript.selectTypeScriptVersion" })
              end,
              desc = "Select TS workspace version",
            },
          },
        },
      },
      setup = {
        vtsls = function(_, opts)
          Snacks.util.lsp.on({ name = "vtsls" }, function(_, client)
            client.commands["_typescript.moveToFileRefactoring"] = function(command)
              ---@type string, string, lsp.Range
              local action, uri, range = unpack(command.arguments)

              local function move(newf)
                client:request("workspace/executeCommand", {
                  command = command.command,
                  arguments = { action, uri, range, newf },
                }, function(err)
                  if err then
                    vim.notify(err.message, vim.log.levels.ERROR)
                  end
                end)
              end

              local fname = vim.uri.to_fname(uri)
              client:request("workspace/executeCommand", {
                command = "typescript.tsserverRequest",
                arguments = {
                  "getMoveToRefactoringFileSuggestions",
                  {
                    file = fname,
                    startLine = range.start.line + 1,
                    startOffset = range.start.character + 1,
                    endLine = range["end"].line + 1,
                    endOffset = range["end"].character + 1,
                  },
                },
              }, function(err, result)
                if err then
                  return vim.notify(err.message, vim.log.levels.ERROR)
                end
                if result and result.success == false and result.message then
                  vim.notify(result.message, vim.log.levels.WARN)
                end
                ---@type string[]
                local files = vim.tbl_get(result or {}, "body", "files") or {}
                table.insert(files, 1, "Enter new path...")
                vim.ui.select(files, {
                  prompt = "Select move destination:",
                  format_item = function(f)
                    return vim.fn.fnamemodify(f, ":~:.")
                  end,
                }, function(f)
                  if f and f:find("^Enter new path") then
                    vim.ui.input({
                      prompt = "Enter move destination:",
                      default = vim.fn.fnamemodify(fname, ":h") .. "/",
                      completion = "file",
                    }, function(newf)
                      return newf and move(newf)
                    end)
                  elseif f then
                    move(f)
                  end
                end)
              end)
            end
          end)

          -- copy typescript settings to javascript
          opts.settings.javascript =
            vim.tbl_deep_extend("force", {}, opts.settings.typescript, opts.settings.javascript or {})
        end,
      },
    },
  },

  -- 格式化。没有这段的话 = 会落到 lsp_format="fallback"，由 vtsls/jsonls 的内置
  -- 格式化器接手 —— 它们不读项目的 .prettierrc / biome.json，团队项目里必然和 CI 打架。
  -- stop_after_first：biome 优先（有 biome.json 的项目），否则 prettierd（常驻进程更快），
  -- 最后退到 prettier。三者都不可用时 conform 静默跳过，不会中断保存。
  {
    "stevearc/conform.nvim",
    optional = true,
    ---@module "conform"
    ---@type conform.setupOpts
    opts = {
      formatters = {
        -- conform 内置的 biome 只设了 cwd 没设 require_cwd（默认 false），于是**没有
        -- biome.json 的项目也会跑 biome**，用它自带的默认风格（双引号 + trailingCommas
        -- all）盖掉项目的 .prettierrc —— 排在 stop_after_first 第一位更是让 prettier
        -- 永远轮不到。加这个开关，让 biome 只在真有 biome 配置的项目里接管。
        biome = { require_cwd = true },
      },
      formatters_by_ft = {
        javascript = { "biome", "prettierd", "prettier", stop_after_first = true },
        javascriptreact = { "biome", "prettierd", "prettier", stop_after_first = true },
        typescript = { "biome", "prettierd", "prettier", stop_after_first = true },
        typescriptreact = { "biome", "prettierd", "prettier", stop_after_first = true },
        json = { "biome", "prettierd", "prettier", stop_after_first = true },
        jsonc = { "biome", "prettierd", "prettier", stop_after_first = true },
        css = { "prettierd", "prettier", stop_after_first = true },
        scss = { "prettierd", "prettier", stop_after_first = true },
        html = { "prettierd", "prettier", stop_after_first = true },
      },
    },
  },
  {
    "mason-org/mason.nvim",
    ---@module "mason"
    ---@type MasonSettings | {ensure_installed: string[]}
    opts = { ensure_installed = { "prettierd", "biome" } },
  },

  -- Filetype icons
  {
    "nvim-mini/mini.icons", -- URL 必须与 ui/core/mini-icons.lua 一致，否则 lazy 会重新 clone
    opts = {
      file = {
        [".eslintrc.js"] = { glyph = "󰱺", hl = "MiniIconsYellow" },
        [".node-version"] = { glyph = "", hl = "MiniIconsGreen" },
        [".prettierrc"] = { glyph = "", hl = "MiniIconsPurple" },
        [".yarnrc.yml"] = { glyph = "", hl = "MiniIconsBlue" },
        ["eslint.config.js"] = { glyph = "󰱺", hl = "MiniIconsYellow" },
        ["package.json"] = { glyph = "", hl = "MiniIconsGreen" },
        ["tsconfig.json"] = { glyph = "", hl = "MiniIconsAzure" },
        ["tsconfig.build.json"] = { glyph = "", hl = "MiniIconsAzure" },
        ["yarn.lock"] = { glyph = "", hl = "MiniIconsBlue" },
      },
    },
  },
}
