# Canvas

用 `draw(c)` 在空白画布上绘制字符和 Braille 点阵。`c.width` 是父组件分配的列数，`height` 指定行数或按列数计算行数。用 `c.region` 给图中区域绑定 ID，在事件回调中更新 React 状态。

## 渲染效果（60 列）

点击一格翻转对应的位。第 0 位的权重为 1，点它会把 178 改成 179。悬停时显示该位的权重。少于 40 列时分两行显示，第 0 位在右下角。

```text
┌─────┐┌─────┐┌─────┐┌─────┐┌─────┐┌─────┐┌─────┐┌─────┐
│  1  ││  0  ││  1  ││  1  ││  0  ││  0  ││  1  ││  0  │
└─────┘└─────┘└─────┘└─────┘└─────┘└─────┘└─────┘└─────┘
十进制：178 · 0xB2
-[清零   ]-
```

## JSX 示例

```visualize
function App({ width }) {
  const [value, setValue] = React.useState(0b10110010);
  const columns = width => width >= 40 ? 8 : 4;
  return (
    <Stack gap="s">
      <Canvas height={width => 3 * (8 / columns(width))}
        onClick={id => setValue(v => v ^ (1 << Number(id)))}
        draw={c => {
          const cols = columns(c.width);
          const w = Math.min(7, Math.floor(c.width / cols));
          for (let i = 0; i < 8; i++) {
            const bit = 7 - i;
            const on = (value >> bit) & 1;
            const x = (i % cols) * w;
            const y = Math.floor(i / cols) * 3;
            c.rect(x, y, w, 3, on ? "accent" : "dim");
            c.text(x + Math.floor(w / 2), y + 1, String(on), on ? "success" : "muted");
            c.region(String(bit), { x, y, w, h: 3, hint: "权重 " + (1 << bit) });
          }
        }} />
      <Text>十进制：{value} · 0x{value.toString(16).toUpperCase().padStart(2, "0")}</Text>
      <Button onClick={() => setValue(0)}>清零</Button>
    </Stack>
  );
}
```

## 参数

- `height: number | ((width: number) => number)`
- `draw: (c: CanvasContext) => void`
- `onClick?: (id: string, point?: CanvasPoint) => void`
- `onHover?: (id: string | null) => void`
- `onDrag?: (event: CanvasDrag) => void`

## 绘制与事件

把 Hook 放在 React 组件中，`draw` 只做同步绘制。状态或宽度变化时会重新绘制。`height` 取 1–1500 的整数，同一回复块里画布总面积受 1500 行的限制。

左上角是 `(0, 0)`，向右为 x 正方向，向下为 y 正方向。坐标四舍五入，超出画布的部分裁掉。`w`、`h` 表示宽和高，`line` 包含两端。颜色可用 Pi 主题色、`Theme` 中的名称或 `#RGB`、`#RRGGBB`。

- **字符格**：`measure` 返回文本列数。`text` 写单行文字，`set` 写一个字符。`line` 和 `fillRect` 用单列字符。写入会覆盖原内容；双列字符放不下时整字略过。
- **点阵**：`c.dots` 每个字符格有 2 列 × 4 行点，点阵宽高分别为 `c.width * 2` 和 `c.height * 4`。同格的点共用最后一次绘制的颜色。先画曲线，再用 `c.text` 标注。
- **交互区域**：`region` 始终使用字符格。每个区域用唯一的非空字符串 ID，`hint` 最多 140 字符。重叠时优先选择面积最小的区域，同面积按声明顺序。进入批注模式后可直接给区域写批注。

在 fullscreen 中，`onClick` 的 `point` 和 `onDrag` 的 `start`、`current` 相对于画布左上角，单位为字符格。按住左键并移动后触发 `start`、`move`，松开触发 `end`，调整终端宽度会取消拖动并触发 `cancel`。拖出区域仍跟踪原 ID。`onHover` 在区域变化时接收新 ID，离开时收到 `null`。regular 模式通过终端链接触发 `onClick(id)`，没有指针坐标。

用 `/visualize-gallery canvas-line` 试画一条线段，点击 `source` 查看点阵和拖动的完整写法。

```ts
interface CanvasPoint {
  x: number;
  y: number;
}

interface CanvasDrag {
  id: string;
  start: CanvasPoint;
  current: CanvasPoint;
  phase: "start" | "move" | "end" | "cancel";
}

interface CanvasContext {
  readonly width: number;
  readonly height: number;
  measure(text: string): number;
  set(x: number, y: number, char: string, color?: string): void;
  text(x: number, y: number, text: string, color?: string): void;
  line(x1: number, y1: number, x2: number, y2: number, char: string, color?: string): void;
  rect(x: number, y: number, w: number, h: number, color?: string): void;
  fillRect(x: number, y: number, w: number, h: number, char: string, color?: string): void;
  region(id: string, rect: { x: number; y: number; w: number; h: number; hint?: string }): void;
  readonly dots: DotContext;
}

interface DotContext {
  readonly width: number;
  readonly height: number;
  set(x: number, y: number, color?: string): void;
  line(x1: number, y1: number, x2: number, y2: number, color?: string): void;
  rect(x: number, y: number, w: number, h: number, color?: string): void;
  fillRect(x: number, y: number, w: number, h: number, color?: string): void;
  circle(cx: number, cy: number, radius: number, color?: string): void;
}
```
