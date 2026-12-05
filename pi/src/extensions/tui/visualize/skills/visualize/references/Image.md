# Image

将 `src` 换成已有截图的路径或 base64 data URI，支持 PNG、JPEG、GIF、WebP。支持 Kitty graphics protocol 时显示图片，否则显示带文件信息的边框。本地文件的完整路径在下方折行显示。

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
