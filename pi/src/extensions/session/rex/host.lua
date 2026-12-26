local block = assert(rex.session.describe_block({ block_id = rex.block_id })).block
local id = assert(block.host_id)
if id == assert(rex.call("server.status", {})).host_id then
  return { id = id, label = "local" }
end

local list = rex.call("hosts.list", {})
for _, host in ipairs(list and list.hosts or {}) do
  if host.host_id == id then
    return { id = id, label = host.label }
  end
end
return { id = id }
