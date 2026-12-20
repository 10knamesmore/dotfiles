local Viewport = {}
Viewport.__index = Viewport

local function clamp(n, lo, hi)
  return math.max(lo, math.min(hi, n))
end

-- Kitty 把远端对齐到格子边界，X/Y 从近端扣除不足一格的像素。
local function axis(pixels, center, cells, cell, scale)
  local capacity = cells * cell
  local length = clamp(math.floor(capacity / scale + 0.5), 1, pixels)
  center = clamp(center, length / 2, pixels - length / 2)
  local size = clamp(math.floor(pixels * scale + 0.5), 1, capacity)
  local span = math.ceil(size / cell)
  return {
    center = center,
    start = math.floor(center - length / 2 + 0.5),
    length = length,
    span = span,
    inset = span * cell - size,
    origin = math.floor((cells - span) / 2),
  }
end

function Viewport.new(width, height)
  return setmetatable({
    width = width,
    height = height,
    cx = width / 2,
    cy = height / 2,
    zoom = 1,
  }, Viewport)
end

function Viewport:layout(cols, rows, cw, ch)
  self.cols, self.rows, self.cw, self.ch = cols, rows, cw, ch
  self.fit = math.min(cols * cw / self.width, rows * ch / self.height)
  self.scale = self.zoom == "native" and 1 or self.fit * self.zoom
  local x = axis(self.width, self.cx, cols, cw, self.scale)
  local y = axis(self.height, self.cy, rows, ch, self.scale)
  self.cx, self.cy = x.center, y.center
  self.crop_width, self.crop_height = x.length, y.length
  local opts = {
    x = x.start,
    y = y.start,
    w = x.length,
    h = y.length,
    c = x.span,
    r = y.span,
    X = x.inset,
    Y = y.inset,
  }
  return y.origin, x.origin, opts
end

function Viewport:magnify(factor, x, y)
  local scale = clamp(self.scale * factor, math.min(1, self.fit), math.max(1, self.fit * 16))
  if scale == self.scale then
    return
  end
  if x and y < self.rows then
    local function shift(pos, cells, cell, pixels)
      local delta = (pos + 0.5 - cells / 2) * cell
      local edge = pixels * self.scale / 2
      return clamp(delta, -edge, edge) * (1 / self.scale - 1 / scale)
    end
    self.cx = self.cx + shift(x, self.cols, self.cw, self.width)
    self.cy = self.cy + shift(y, self.rows, self.ch, self.height)
  end
  self.zoom = scale == self.fit and 1 or scale == 1 and "native" or scale / self.fit
end

function Viewport:pan(dx, dy)
  self.cx = self.cx + dx * math.max(1, self.crop_width / 4)
  self.cy = self.cy + dy * math.max(1, self.crop_height / 4)
end

function Viewport:drag(dx, dy)
  self.cx = self.cx - dx * self.cw / self.scale
  self.cy = self.cy - dy * self.ch / self.scale
end

return Viewport
