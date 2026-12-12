local source = rex.args.source
local view = assert(rex.session.view({}))
local nearby = {}
local other_pi = false
for _, window in ipairs(view.windows) do
  local terminals = {}
  local host
  for _, layer in ipairs(window.layers) do
    for _, block in ipairs(layer.blocks) do
      if block.creator_name == "com.superlogical.terminal" then
        terminals[block.block_id] = block.host_id
        if block.block_id == source then
          host = block.host_id
        end
      end
    end
  end
  for id, host_id in pairs(terminals) do
    nearby[id] = host_id == host
    if nearby[id] and id ~= source then
      local status = assert(rex.block.call("com.superlogical.terminal", "program_status", { block_id = id }))
      for _, entry in ipairs(status.records) do
        if entry.effective_app == "pi" then
          other_pi = true
        end
      end
    end
  end
end
return { nearby = nearby, other_pi = other_pi }
