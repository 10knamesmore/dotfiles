# Image

将 `src` 换成已有截图的路径或 base64 data URI，支持 PNG、JPEG、GIF、WebP。支持 Kitty graphics protocol 时显示图片，否则显示带文件信息的边框。本地文件的完整路径在下方折行显示。在 fullscreen 模式中点击图片打开大图：滚轮在指针处缩放，按住左键拖动平移；点 `Fit` 看全图，点 `Close` 返回。也可用 `+` / `-`、方向键和 `Esc` 操作。有 Tooltip 详情时用 Shift+点击展开。

## 渲染效果（60 列）

Kitty 中图框内显示左蓝右绿的色样，下方显示图注。这里展示纯文本终端中的图片信息。

```text
╭╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╮
╎ ▒ 配色色样                       ╎
╎ inline.png · 96×24 · png · 1 KB  ╎
╎ 左：主色；右：辅助色             ╎
╰╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Image alt="配色色样" caption="左：主色；右：辅助色"
      src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAATElEQVR4nO3QMREAIAwEsPrCA2KwgB7soAcJjP0hd1GQmutGGWdHqfYRQYIECQrSPiJIkCBBQQQJEiRIkCBBggSFaB8RJEiQoCCCPh6TfIVEbYbTFAAAAABJRU5ErkJggg==" />
  );
}
```

## 参数

- `src: string`（最多 100000 字符）
- `alt?: string`
- `caption?: string`
- `tooltips?: Array<Tooltip>`

可搭配：[Tooltip]。

`Tooltip.target`：固定填写 `image`。

[Tooltip]: Tooltip.md
