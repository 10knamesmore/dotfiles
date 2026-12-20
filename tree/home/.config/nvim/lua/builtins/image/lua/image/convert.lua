local M = {}

---@alias ImageSource {path: string} | {png: string, name: string}
---@class ImagePicture
---@field png string
---@field width integer
---@field height integer

local function uint32(data, offset)
  local a, b, c, d = data:byte(offset, offset + 3)
  return ((a * 256 + b) * 256 + c) * 256 + d
end

--- 从 PNG 的 IHDR 读取实际传给终端的像素尺寸，包括方向校正和旋转。
---@return ImagePicture?, string?
function M.picture(png)
  if #png < 33 or png:sub(1, 8) ~= "\137PNG\r\n\26\n" or png:sub(13, 16) ~= "IHDR" then
    return nil, "无法读取 PNG 图片"
  end
  local width, height = uint32(png, 17), uint32(png, 21)
  if width == 0 or height == 0 then
    return nil, "PNG 尺寸无效"
  end
  return { png = png, width = width, height = height }
end

-- 从 mini.files 进入查看器时可以复用刚刚完成的转换。
local last_key, last_picture

---@param source ImageSource
---@param angle integer 顺时针角度
---@param callback fun(picture?: ImagePicture, error?: string)
---@return fun() cancel
function M.load(source, angle, callback)
  local cancelled, job
  local function cancel()
    cancelled = true
    if job and not job:is_closing() then
      job:kill(15)
    end
  end

  vim.schedule(function()
    if cancelled then
      return
    end
    local path, key = source.path
    if path then
      local stat = vim.uv.fs_stat(path)
      if not stat or stat.type ~= "file" then
        return callback(nil, "无法读取图片: " .. path)
      end
      key = table.concat({ path, stat.mtime.sec, stat.mtime.nsec, stat.size, angle }, ":")
      if key == last_key then
        return callback(last_picture)
      end
    end

    local function finish(png)
      local picture, err = M.picture(png)
      if key and picture then
        last_key, last_picture = key, picture
      end
      callback(picture, err)
    end

    if angle == 0 then
      if source.png then
        return finish(source.png)
      elseif path:lower():match("%.png$") then
        local ok, data = pcall(vim.fn.readblob, path)
        if not ok then
          return callback(nil, data)
        end
        return finish(data)
      end
    end

    local cmd = { "magick", path and path .. "[0]" or "png:-", "-auto-orient" }
    if angle ~= 0 then
      vim.list_extend(cmd, { "-rotate", tostring(angle) })
    end
    vim.list_extend(cmd, { "-strip", "png:-" })
    local function on_exit(out)
      if cancelled then
        return
      end
      if out.code ~= 0 then
        return callback(nil, vim.trim(out.stderr or "图片转换失败"))
      end
      finish(out.stdout)
    end
    local ok, proc = pcall(vim.system, cmd, { stdin = source.png }, vim.schedule_wrap(on_exit))
    if not ok then
      return callback(nil, tostring(proc))
    end
    job = proc
  end)
  return cancel
end

return M
