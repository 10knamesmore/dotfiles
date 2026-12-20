local M = {}
local ts = vim.treesitter
local escaped = require("config.shell_escapes")
local treesitter = require("utils.treesitter")

local function words(list)
  local set = {}
  for word in list:gmatch("%S+") do
    set[word] = true
  end
  return set
end

local subcommands = words("git gh cargo rustup npm pnpm yarn bun uv pip pip3 docker podman kubectl brew go systemctl")
local wrappers = words("env sudo command exec")
local options = {
  git = words("-C -c --git-dir --work-tree --namespace --config-env"),
  ["git log"] = words("-n --max-count --author --since --until"),
  ["git commit"] = words("-m --message -F --file"),
  ["git fetch"] = words("--depth --deepen -j --jobs"),
  ["git push"] = words("-o --push-option"),
  pnpm = words("-C --dir --cwd --prefix -F --filter --workspace"),
  cargo = words("-p --package --features --target --manifest-path --config"),
  docker = words("-H --host --context --config"),
  kubectl = words("-n --namespace --context --kubeconfig"),
  node = words("--input-type -r --require --import --loader"),
  uv = words("--directory --project --python"),
  env = words("-u --unset -C --chdir"),
  sudo = words("-u --user -g --group -h --host"),
}
options.npm, options.yarn = options.pnpm, options.pnpm
options.nodejs, options.podman = options.node, options.docker
options["git rev-list"] = options["git log"]
options["git merge"], options["git tag"] = options["git commit"], options["git commit"]
options["git pull"], options["git clone"] = options["git fetch"], options["git fetch"]

local function basename(name)
  return (name:match("([^/]*)$"):gsub("^\\", ""))
end

local function interpreter(program)
  if program == "node" or program == "nodejs" then
    return "javascript"
  elseif program == "bash" or program == "sh" or program == "zsh" then
    return "bash"
  elseif program:match("^python[%d.]*$") then
    return "python"
  end
end

local function dynamic(node)
  for child in node:iter_children() do
    local kind = child:type()
    if
      kind == "simple_expansion"
      or kind == "expansion"
      or kind == "command_substitution"
      or kind == "arithmetic_expansion"
    then
      return true
    end
  end
  return false
end

-- 每种样式在一个参数内占一个区间，例如 --color=always 有三段。
local function mark(arg, role, from, to)
  local row, col, end_row, end_col = arg.node:range()
  if to then
    end_row, end_col = row, col + to
  end
  arg[role] = { row, col + (from or 0), end_row, end_col }
end

local function value(arg, role, skip)
  local text = arg.text:sub((skip or 0) + 1)
  if text == "" or text:find("^[\"'`$]") then
    return
  end
  if text:find("[*?]") or text:find("%[.-%]") then
    role = "special"
  elseif
    text == "."
    or text == ".."
    or text == "~"
    or (text:find("/") and not text:find("^@") and not text:find("://"))
  then
    role = "path"
  elseif tonumber(text) then
    role = "value"
  end
  if role then
    mark(arg, role, skip)
  end
end

local function inject(arg, language, skip)
  local node = arg.node
  skip = skip or 0
  local opening = arg.text:sub(skip + 1, skip + 1)
  if skip > 0 and node:type() == "concatenation" then
    local last = node:named_child(node:named_child_count() - 1)
    if last and select(3, last:start()) == select(3, node:start()) + skip then
      node = last
    end
  end
  if language ~= "bash" and dynamic(node) then
    return
  end
  local kind = node:type()
  if kind == "string" or kind == "raw_string" or kind == "ERROR" then
    local sr, sc, er, ec = node:range()
    if opening ~= '"' and opening ~= "'" then
      return
    end
    local closing = not node:has_error() and 1 or 0
    arg.content = { sr, sc + 1, er, ec - closing }
  elseif language:find("^shell_") and (kind == "word" or kind == "number" or kind == "concatenation") then
    mark(arg, "content", skip)
  else
    return
  end
  local range = arg.content
  if range[1] < range[3] or range[2] < range[4] then
    arg.language = language
    if opening ~= "'" and arg.text:find("\\", 1, true) then
      arg.quoting = opening == '"' and "double" or "bare"
    end
  end
end

local searches = { rg = "shell_regex", grep = "shell_bre", egrep = "shell_ere", fgrep = "fixed" }
local common_values = words("A B C d m after-context before-context context max-count context-separator")
local grep_values =
  words("D devices directories include include-dir exclude exclude-dir exclude-from binary-files label")
local rg_values = words([[
  g t T r E M j glob iglob type type-not type-add type-clear ignore-file max-filesize max-depth
  encoding threads pre pre-glob engine dfa-size-limit regex-size-limit replace color colors sort sortr
  max-columns path-separator field-match-separator field-context-separator hostname-bin hyperlink-format
]])

local function search(program, args, index)
  local rg = program == "rg"
  local flags = rg and rg_values or grep_values
  local language = searches[program]
  local patterns, first, explicit, files_only = {}, nil, false, false
  local function flag(name)
    if name == "F" or name == "fixed-strings" then
      language = "fixed"
    elseif rg and name == "no-fixed-strings" then
      language = "shell_regex"
    elseif not rg and (name == "E" or name == "extended-regexp") then
      language = "shell_ere"
    elseif not rg and (name == "G" or name == "basic-regexp") then
      language = "shell_bre"
    elseif not rg and (name == "P" or name == "perl-regexp") then
      language = "shell_regex"
    elseif rg and (name == "files" or name == "type-list") then
      files_only = true
    elseif name == "e" or name == "regexp" then
      explicit = true
      return "pattern"
    elseif name == "f" or name == "file" then
      explicit = true
      return "path"
    elseif common_values[name] or flags[name] then
      return "value"
    end
  end

  local parsing = true
  while args[index] do
    local arg = args[index]
    local text = arg.text
    index = index + 1
    if parsing and text == "--" then
      mark(arg, "operator")
      parsing = false
    elseif parsing and text:find("^%-.") then
      local long = text:match("^%-%-([^=]+)")
      local role, prefix
      if long then
        role, prefix = flag(long), #long + 2
      else
        for i = 2, #text do
          role, prefix = flag(text:sub(i, i)), i
          if role then
            break
          end
        end
      end
      mark(arg, "option", 0, prefix)
      local skip = prefix
      if (long or rg) and text:sub(prefix + 1, prefix + 1) == "=" then
        mark(arg, "operator", prefix, prefix + 1)
        skip = skip + 1
      elseif role and prefix == #text then
        arg, skip = args[index], 0
        index = index + 1
      end
      if arg and role == "pattern" then
        patterns[#patterns + 1] = { arg, skip }
      elseif arg and (role or skip < #text) then
        value(arg, role or "value", skip)
      end
    elseif not first then
      first = arg
    else
      value(arg, "path")
    end
  end
  -- -e、-f 和 -F 也可以写在第一个位置参数之后。
  if first and (explicit or files_only) then
    value(first, "path")
  elseif first then
    patterns[1] = { first, 0 }
  end
  if not files_only and language ~= "fixed" then
    for _, pair in ipairs(patterns) do
      inject(pair[1], language, pair[2])
    end
  end
end

local function classify(program, args)
  local i, count, parsing = 1, 0, true
  local command, lang = nil, interpreter(program)
  while args[i] do
    if searches[program] then
      return search(program, args, i)
    end
    local arg = args[i]
    local text = arg.text
    i = i + 1
    if parsing and text == "--" then
      mark(arg, "operator")
      parsing = false
    elseif parsing and text:find("^%-%-?%a") then
      local flag = text:match("^[^=]+")
      mark(arg, "option", 0, #flag)
      if #flag < #text then
        mark(arg, "operator", #flag, #flag + 1)
      end
      local inline = lang == "javascript"
          and (flag == "-e" or flag == "--eval" or flag == "-p" or flag == "--print" or flag == "-pe")
        or (lang == "bash" or lang == "python") and flag:find("^%-%a*c$")
      if inline and count == 0 then
        if #flag < #text then
          inject(arg, lang, #flag + 1)
        elseif args[i] then
          inject(args[i], lang)
          i = i + 1
        end
        lang = nil
      elseif #flag < #text then
        value(arg, "value", #flag + 1)
      elseif lang == "python" and flag == "-m" and args[i] then
        mark(args[i], "module")
        program, lang, i = args[i].text, nil, i + 1
      else
        local flags = options[command] or options[program]
        if flags and flags[flag] and args[i] then
          value(args[i], "value")
          i = i + 1
        end
      end
    elseif wrappers[program] then
      if not text:find("=") then
        program = basename(text)
        lang, parsing = interpreter(program), true
        mark(arg, "call")
      end
    elseif parsing and not command and subcommands[program] then
      command = program .. " " .. text
      mark(arg, "special")
    else
      if count == 0 and text ~= "-" then
        lang = nil
      end
      if command == "git push" or command == "git pull" or command == "git fetch" then
        mark(arg, count == 0 and "path" or "value")
      elseif command == "git add" or command == "git rm" or command == "git restore" or command == "git mv" then
        value(arg, "path")
      else
        value(arg)
      end
      count = count + 1
    end
  end
  return lang
end

-- 同一棵树内，高亮和语言注入共享一次参数分析。缓存只保留字节范围，不持有旧树的节点。
local by_tree = setmetatable({}, { __mode = "k" })
local function analyze(command, source)
  local tree, id = command:tree(), command:id()
  local cache = by_tree[tree]
  if not cache then
    cache = {}
    by_tree[tree] = cache
  end
  if cache[id] then
    return cache[id]
  end
  local args, result = {}, {}
  local function add(node)
    local arg = { node = node, text = ts.get_node_text(node, source) }
    args[#args + 1] = arg
    result[node:id()] = arg
  end
  for _, node in ipairs(command:field("argument")) do
    add(node)
  end
  local tail = command:next_named_sibling()
  if tail and tail:type() == "ERROR" and ts.get_node_text(tail, source):find("^[\"']") then
    add(tail)
  end
  local name = command:field("name")[1]
  if name then
    result.stdin = classify(basename(ts.get_node_text(name, source)), args)
  end
  for _, arg in ipairs(args) do
    arg.node, arg.text = nil, nil
  end
  cache[id] = result
  return result
end

local function heredoc_language(name)
  if treesitter.have(name) then
    return ts.language.get_lang(name)
  end
  local ft = vim.filetype.match({ filename = "heredoc." .. name })
  if ft and treesitter.have(ft) then
    return ts.language.get_lang(ft)
  end
end

local output_ops = words("> >> >| &> &>> >&")
local function output_language(command, statement, redirect, source)
  local output
  -- >file 在命令前、<< 前、<< 后分别挂在这三个节点上。
  for _, parent in ipairs({ command, statement, redirect }) do
    for _, file in ipairs(parent:field("redirect")) do
      if file:type() == "file_redirect" then
        local fd = file:field("descriptor")[1]
        local op = file:child(fd and 1 or 0):type()
        if output_ops[op] and (not fd or ts.get_node_text(fd, source) == "1") then
          output = file:field("destination")[1]
        end
      end
    end
  end
  local ext = output and ts.get_node_text(output, source):match("%.([%w_]+)['\"]?$")
  return ext and heredoc_language(ext:lower())
end

local function heredoc(node, source)
  local redirect = node:parent()
  if redirect:type() ~= "heredoc_redirect" then
    return {}
  end
  local delimiter = node:next_named_sibling()
  local marker
  if delimiter and not delimiter:missing() then
    marker = ts.get_node_text(delimiter, source):lower()
    -- nvim-treesitter 的 Bash 查询会优先用已识别的结束标记注入语言。
    if treesitter.have(marker) then
      return {}
    end
  else
    local start = redirect:named_child(redirect:field("descriptor")[1] and 1 or 0)
    marker = ts.get_node_text(start, source):lower():gsub("['\"\\]", "")
  end
  local statement = redirect:parent()
  local command = statement:field("body")[1]
  if command and command:type() == "pipeline" then
    command = command:named_child(command:named_child_count() - 1)
  end
  local lang = marker:match("^[%w_]+$") and heredoc_language(marker)
  if not lang and command then
    lang = output_language(command, statement, redirect, source)
    if not lang and command:type() == "command" then
      lang = analyze(command, source).stdin
    end
  end
  if lang and not (lang == "python" and dynamic(node)) then
    return { language = lang, content = { node:range() } }
  end
  return {}
end

local function parts(node, source)
  if node:type() == "heredoc_body" then
    return heredoc(node, source)
  end
  local command = node:parent()
  if node:type() == "ERROR" then
    command = node:prev_named_sibling()
  end
  if command and command:type() == "command" then
    return analyze(command, source)[node:id()] or {}
  end
  return {}
end

function M.setup()
  ts.language.register("bash", "zsh")
  -- 自定义范围指令让高亮器按可能存在 conceal 处理，换行窗口会因此同步解析。
  vim.api.nvim_create_autocmd({ "FileType", "BufWinEnter" }, {
    group = vim.api.nvim_create_augroup("shell_conceal", { clear = true }),
    callback = function(ev)
      local shell = ts.language.get_lang(vim.bo[ev.buf].filetype) == "bash"
      local previous = vim.b[ev.buf].shell_conceal
      if not shell and not previous then
        return
      end
      previous = previous or {}
      for _, win in ipairs(vim.fn.win_findbuf(ev.buf)) do
        local wo = vim.wo[win][0]
        local key = tostring(win)
        if shell then
          previous[key] = previous[key] or wo.conceallevel
          wo.conceallevel = 0
        elseif wo.conceallevel == 0 then
          wo.conceallevel = previous[key] or vim.go.conceallevel
        end
      end
      vim.b[ev.buf].shell_conceal = shell and previous or nil
    end,
  })
  escaped.setup()
  ts.query.add_predicate("shell-part?", function(match, _, source, pred)
    return parts(match[pred[2]][1], source)[pred[3]] ~= nil
  end)
  ts.query.add_directive("shell-range!", function(match, _, source, pred, metadata)
    local id = pred[2]
    metadata[id] = { range = parts(match[id][1], source)[pred[3]] }
  end)
  local loaded = {}
  ts.query.add_directive("shell-inject!", function(match, _, source, pred, metadata)
    local id = pred[2]
    local node = match[id][1]
    local part = parts(node, source)
    local lang = part.language
    if not loaded[lang] then
      if lang:find("^shell_") then
        local path = vim.api.nvim_get_runtime_file("parser/regex.*", false)[1]
        if path then
          loaded[lang] = ts.language.add(lang, { path = path, symbol_name = "regex" })
        end
      else
        loaded[lang] = ts.language.add(lang)
      end
      if not loaded[lang] then
        return
      end
    end
    if part.quoting and type(source) == "number" and escaped.highlight(node, source, part) then
      return
    end
    metadata["injection.language"] = lang
    metadata["injection.include-children"] = true
    metadata[id] = { range = part.content }
  end)
end

return M
