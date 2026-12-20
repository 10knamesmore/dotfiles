-- mini file 文件浏览/管理
-- <leader>e 打开于当前文件
--
local path_utils = require("utils.path")

--- dotfiles 是否可见（`.` 切换）。这是唯一真相源：filter 和右下角 footer 都读它。
---
--- MiniFiles.open 会在 explorer 重建时从全局 setup 重新生成 opts，因此 filter 必须在
--- 调用时读取此变量；把可见性同时存进 filter 闭包会让 footer 与实际过滤状态分叉。
local show_dotfiles = false

--- 在调用时读取 show_dotfiles，使重建后的 explorer 与 footer 使用同一状态。
---@param fs_entry { fs_type: string, name: string, path: string }
---@return boolean
local filter_dotfiles = function(fs_entry)
  return show_dotfiles or not vim.startswith(fs_entry.name, ".")
end

--- 按文件名中的连续数字段比较 natural order，不把数字转成 Lua number。
--- 数值相同时，位数更少的数字段优先，例如 `2` 排在 `02` 前面。
---@param a string
---@param b string
---@return boolean is_less `a` 是否应排在 `b` 前面
local natural_name_less = function(a, b)
  local a_lower, b_lower = a:lower(), b:lower()
  local a_index, b_index = 1, 1

  while a_index <= #a_lower and b_index <= #b_lower do
    local a_char, b_char = a_lower:sub(a_index, a_index), b_lower:sub(b_index, b_index)
    local a_is_digit, b_is_digit = a_char:match("%d") ~= nil, b_char:match("%d") ~= nil

    if a_is_digit and b_is_digit then
      local a_digits, b_digits = a_lower:match("%d+", a_index), b_lower:match("%d+", b_index)
      local a_value, b_value = a_digits:match("^0*(%d+)$"), b_digits:match("^0*(%d+)$")

      if #a_value ~= #b_value then
        return #a_value < #b_value
      end
      if a_value ~= b_value then
        return a_value < b_value
      end
      if #a_digits ~= #b_digits then
        return #a_digits < #b_digits
      end

      a_index, b_index = a_index + #a_digits, b_index + #b_digits
    else
      if a_char ~= b_char then
        return a_char < b_char
      end

      a_index, b_index = a_index + 1, b_index + 1
    end
  end

  if #a_lower ~= #b_lower then
    return #a_lower < #b_lower
  end

  return a < b
end

--- 保持目录优先，并在目录组和文件组内按文件名的 natural order 排序。
---@param fs_entries { fs_type: string, name: string, path: string }[]
---@return { fs_type: string, name: string, path: string }[] fs_entries 排序后的原数组
local sort_naturally = function(fs_entries)
  table.sort(fs_entries, function(a, b)
    local a_is_dir, b_is_dir = a.fs_type == "directory", b.fs_type == "directory"
    if a_is_dir ~= b_is_dir then
      return a_is_dir
    end

    return natural_name_less(a.name, b.name)
  end)

  return fs_entries
end

local function set_tab_root_on_file_enter(args)
  if not vim.t.mini_files_transient or vim.bo[args.buf].buftype ~= "" then
    return
  end
  local filepath = path_utils.bufpath(args.buf)
  local stat = filepath and vim.uv.fs_stat(filepath)
  if not stat or stat.type ~= "file" then
    return
  end
  vim.t.mini_files_transient = nil
  local spec = vim.tbl_filter(function(detector)
    return detector ~= "cwd"
  end, vim.g.root_spec)
  local roots = path_utils.detect({ all = false, buf = args.buf, spec = spec })
  vim.cmd.tcd(vim.fn.fnameescape(roots[1] and roots[1].paths[1] or vim.fs.dirname(filepath)))
end

--- 关闭尚未进入实际文件的临时 mini.files 标签页。
---@param tab_id integer
local close_transient_mini_files_tab = function(tab_id)
  if not vim.t[tab_id].mini_files_transient then
    return
  end
  vim.schedule(function()
    if vim.api.nvim_tabpage_is_valid(tab_id) and vim.t[tab_id].mini_files_transient then
      vim.t[tab_id].mini_files_transient = nil
      if #vim.api.nvim_list_tabpages() > 1 then
        vim.cmd(vim.api.nvim_tabpage_get_number(tab_id) .. "tabclose")
      end
    end
  end)
end

local function explorer_anchor()
  local path = vim.api.nvim_buf_get_name(0)
  if path:sub(1, 1) == "/" then
    local stat = vim.uv.fs_stat(path)
    if stat and (stat.type == "file" or stat.type == "directory") then
      return path
    end
    for parent in vim.fs.parents(path) do
      if vim.fn.isdirectory(parent) == 1 then
        return parent
      end
    end
  end
  return vim.fn.getcwd()
end

--- 在新标签页中以当前路径为锚点打开 mini.files。
local open_mini_files_in_new_tab = function()
  local anchor = explorer_anchor()
  vim.cmd.tabnew()
  vim.t.mini_files_transient = true
  require("mini.files").open(anchor, true)
end

local symlink_target_ns = vim.api.nvim_create_namespace("mini-files-symlink-target")

--- 将主目录前缀折叠为 `~`，便于缩短路径显示。
---@param path string
---@return string
local shorten_home_path = function(path)
  local home = vim.uv.os_homedir()
  if not home or path:sub(1, 1) ~= "/" then
    return path
  end

  local relative = vim.fs.relpath(home, path)
  if not relative then
    return path
  end
  return relative == "." and "~" or "~/" .. relative
end

--- 返回条目文件名；若为符号链接则追加 ` -> 目标`（目标经 home 折叠），与行尾 virt_text 显示一致。
---@param path string
---@return string
local filename_with_link = function(path)
  local target = vim.uv.fs_readlink(path)
  return vim.fs.basename(path) .. (target and " -> " .. shorten_home_path(target) or "")
end

--- 返回条目绝对路径；若为符号链接则追加 ` -> 目标`（目标经 home 折叠）。
---@param path string
---@return string
local path_with_link = function(path)
  local target = vim.uv.fs_readlink(path)
  return path .. (target and " -> " .. shorten_home_path(target) or "")
end

-- mini.files 按行生成前缀，预览只处理首屏；紧随其后的 BufferUpdate 接收这一批条目。
local entries = {}
---@param fs_entry { path: string, name: string }
---@return string, string
local prefix_with_symlink_icon = function(fs_entry)
  local stat = vim.uv.fs_lstat(fs_entry.path)
  entries[#entries + 1] = { name = fs_entry.name, directory = stat and stat.type == "directory" }
  if stat and stat.type == "link" then
    entries[#entries].target = vim.uv.fs_readlink(fs_entry.path)
    return "󰌷 ", "MiniIconsGreen"
  end

  return MiniFiles.default_prefix(fs_entry)
end

--- 在 mini.files 行尾渲染符号链接的目标路径。
---@param buf_id integer
local show_symlink_targets = function(buf_id, batch)
  vim.api.nvim_buf_clear_namespace(buf_id, symlink_target_ns, 0, -1)

  for line, entry in ipairs(batch) do
    if entry.target then
      vim.api.nvim_buf_set_extmark(buf_id, symlink_target_ns, line - 1, 0, {
        virt_text = { { "-> " .. shorten_home_path(entry.target), "Comment" } },
        virt_text_pos = "eol",
      })
    end
  end
end

--- 为 mini.files 创建分屏打开映射，并更新目标窗口。
---@param buf_id integer
---@param lhs string
---@param direction string
local map_split = function(buf_id, lhs, direction)
  --- 在新分屏中打开当前条目。
  local rhs = function()
    local entry = MiniFiles.get_fs_entry()
    if not entry or entry.fs_type ~= "file" then
      return
    end
    local cur_target = MiniFiles.get_explorer_state().target_window
    local new_target = vim.api.nvim_win_call(cur_target, function()
      vim.cmd(direction .. " split")
      return vim.api.nvim_get_current_win()
    end)

    MiniFiles.set_target_window(new_target)

    require("mini.files").go_in()
  end

  -- Adding `desc` will result into `show_help` entries
  local desc = "Split " .. direction
  vim.keymap.set("n", lhs, rhs, { buffer = buf_id, desc = desc })
end

return {
  "nvim-mini/mini.files",
  keys = {
    {
      "<leader>e",
      function()
        require("mini.files").open(explorer_anchor(), true)
      end,
      desc = "Open mini.files (current file)",
    },
    {
      "<leader>tn",
      open_mini_files_in_new_tab,
      desc = "New tab with mini.files",
    },
  },
  opts = {
    windows = {
      preview = true,
      width_preview = 80,
    },
    content = {
      filter = filter_dotfiles,
      prefix = prefix_with_symlink_icon,
      sort = sort_naturally,
    },
    mappings = {
      go_in_plus = "",
      go_out_plus = "",
      trim_left = "H",
      trim_right = "L",
      reset = "<Esc>",
    },
    options = {
      permanent_delete = false,
      lsp_timeout = 0, -- 禁用创建、删除、重命名的 LSP 联动。
    },
  },
  config = function(_, opts)
    require("mini.files").setup(opts)
    local mini_files_git = require("utils.mini-files.git")
    mini_files_git.setup()
    require("utils.mini-files.image").setup()

    vim.api.nvim_create_autocmd("BufEnter", {
      group = vim.api.nvim_create_augroup("MiniFilesTabRoot", { clear = true }),
      callback = set_tab_root_on_file_enter,
    })

    -- 拒绝丢弃待同步操作时，refresh 不重建当前目录，但仍会触发 WindowUpdate。
    local toggling
    local toggle_dotfiles = function()
      toggling = vim.api.nvim_get_current_buf()
      show_dotfiles = not show_dotfiles
      require("mini.files").refresh({ content = { filter = filter_dotfiles } })
      if toggling then
        show_dotfiles = not show_dotfiles
        toggling = nil
      end
    end

    --- 写入 `+` 寄存器并回读校验。
    --- notify 带 `mini.files:` 前缀以区分 yank-more 的全局 gy（消息几乎同文案）；
    --- 回读不一致时报 ERROR——用于排查「gy 偶发无效果」到底丢在映射层还是剪贴板层。
    ---@param label string
    ---@param text string
    local yank_to_clipboard = function(label, text)
      vim.fn.setreg("+", text)
      local got = vim.fn.getreg("+")
      if got ~= text then
        vim.notify(("mini.files: `+` 寄存器写入失败 (want=%q got=%q)"):format(text, got), vim.log.levels.ERROR)
        return
      end
      vim.notify(("mini.files: yanked %s: %s"):format(label, text), vim.log.levels.INFO)
    end

    --- 复制光标所在条目的文件名到系统剪贴板。
    local yank_filename = function()
      local filepath = (MiniFiles.get_fs_entry() or {}).path
      if filepath == nil then
        vim.notify("Cursor is not on valid entry", vim.log.levels.WARN)
        return
      end

      yank_to_clipboard("filename", filename_with_link(filepath))
    end

    --- 复制光标所在条目的绝对路径到系统剪贴板。
    local yank_filepath = function()
      local filepath = (MiniFiles.get_fs_entry() or {}).path
      if filepath == nil then
        vim.notify("Cursor is not on valid entry", vim.log.levels.WARN)
        return
      end

      yank_to_clipboard("path", path_with_link(filepath))
    end

    --- 复制 visual 选区内所有有效条目到系统剪贴板，每行一项，经 `transform` 提取目标文本。
    --- 在 visual keymap 中 `'<`/`'>` 尚未更新，故用 `line("v")`/`line(".")` 实时取选区两端。
    ---@param label string
    ---@param transform fun(path: string): string
    local yank_selection = function(label, transform)
      local buf_id = vim.api.nvim_get_current_buf()
      local line_start, line_end = vim.fn.line("v"), vim.fn.line(".")
      if line_start > line_end then
        line_start, line_end = line_end, line_start
      end

      -- 退出 visual 模式，避免选区高亮残留（行号已在上面读取，feedkeys 异步退出不影响）。
      vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<Esc>", true, false, true), "n", false)

      local items = {}
      for line = line_start, line_end do
        local fs_entry = MiniFiles.get_fs_entry(buf_id, line)
        if fs_entry then
          table.insert(items, transform(fs_entry.path))
        end
      end

      if #items == 0 then
        vim.notify("No valid entries in selection", vim.log.levels.WARN)
        return
      end

      yank_to_clipboard(("%d %s"):format(#items, label), table.concat(items, "\n"))
    end

    --- 为 mini.files 缓冲区补齐专属按键。
    --- `MiniFilesBufferCreate` 已保证目标就是 mini.files buffer，不依赖 filetype 已就绪。
    ---@param buf_id integer
    local set_mini_files_keymaps = function(buf_id)
      if not vim.api.nvim_buf_is_valid(buf_id) then
        return
      end

      vim.keymap.set("n", ".", toggle_dotfiles, { buffer = buf_id, desc = "Toggle hidden files" })
      vim.keymap.set("n", "<C-a>", mini_files_git.toggle_stage, { buffer = buf_id, desc = "Toggle Git Stage" })
      vim.keymap.set("n", "gy", yank_filename, { buffer = buf_id, desc = "Yank Filename" })
      vim.keymap.set("n", "gY", yank_filepath, { buffer = buf_id, desc = "Yank Absolute Path" })
      vim.keymap.set("x", "gy", function()
        yank_selection("filenames", filename_with_link)
      end, { buffer = buf_id, desc = "Yank Filenames (selection)" })
      vim.keymap.set("x", "gY", function()
        yank_selection("paths", path_with_link)
      end, { buffer = buf_id, desc = "Yank Absolute Paths (selection)" })
      map_split(buf_id, "<C-s>", "belowright horizontal")
      map_split(buf_id, "<C-v>", "belowright vertical")
    end

    vim.api.nvim_create_autocmd("User", {
      pattern = "MiniFilesBufferCreate",
      callback = function(args)
        set_mini_files_keymaps(args.data.buf_id)
      end,
    })
    vim.api.nvim_create_autocmd("User", {
      pattern = "MiniFilesBufferUpdate",
      callback = function(args)
        local buf_id = args.data.buf_id
        if toggling == buf_id then
          toggling = nil
        end
        local batch = entries
        entries = {}
        show_symlink_targets(buf_id, batch)
        mini_files_git.update_entries(buf_id, batch)
      end,
    })

    --- 关闭未进入实际文件的临时 mini.files 标签页。
    vim.api.nvim_create_autocmd("User", {
      pattern = "MiniFilesExplorerClose",
      callback = function()
        close_transient_mini_files_tab(vim.api.nvim_get_current_tabpage())
      end,
    })

    --- 在 mini.files 窗口打开时应用浮窗样式。
    vim.api.nvim_create_autocmd("User", {
      pattern = "MiniFilesWindowOpen",
      callback = function(args)
        local win_id = args.data.win_id

        -- Customize window-local settings
        vim.wo[win_id].winblend = 10
        local config = vim.api.nvim_win_get_config(win_id)
        config.border, config.title_pos = "rounded", "right"
        vim.api.nvim_win_set_config(win_id, config)
      end,
    })

    --- 在窗口边框右下角常驻显示 dotfiles 过滤状态（`.` 切换）。
    --- 区分「目录里没有隐藏文件」和「隐藏文件被过滤了」两种情况。
    vim.api.nvim_create_autocmd("User", {
      pattern = "MiniFilesWindowUpdate",
      callback = function(args)
        if toggling then
          return
        end
        local win_id = args.data.win_id
        local config = vim.api.nvim_win_get_config(win_id)
        config.footer = show_dotfiles and { { " 󰈈 dot", "MiniFilesTitleFocused" } } or { { " 󰈉 dot", "Comment" } }
        config.footer_pos = "right"
        vim.api.nvim_win_set_config(win_id, config)
      end,
    })
  end,
}
