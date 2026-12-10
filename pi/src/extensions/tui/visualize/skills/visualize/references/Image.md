# Image

将 `src` 换成已有截图的路径或 base64 data URI，支持 PNG、JPEG、GIF、WebP。支持 Kitty graphics protocol 时显示图片，否则显示带文件信息的边框。本地文件的完整路径在下方折行显示。在 fullscreen 模式中点击图片打开大图：滚轮在指针处缩放，按住左键拖动平移；点 `Fit` 看全图，点 `Close` 返回。也可用 `+` / `-`、方向键和 `Esc` 操作。有 Tooltip 详情时用 Shift+点击展开。

- `src: string`（最多 100000 字符）
- `alt?: string`
- `caption?: string`
- `tooltips?: Array<Tooltip>`

可搭配：[Tooltip]。

`Tooltip.target`：固定填写 `image`。

```visualize
function App({ width }) {
  return (
    <Image src="profile.png" alt="请求耗时的火焰图" caption="搜索请求：解析与查询阶段" />
  );
}
```

[Tooltip]: Tooltip.md
