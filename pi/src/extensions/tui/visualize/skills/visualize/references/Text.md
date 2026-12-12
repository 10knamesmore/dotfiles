# Text

按可用列数折行显示文字，默认 `body`。文字、数字、Span 和 FileLink 一起折行；标题、次要说明和代码样式由 `variant` 指定。

## 渲染效果（60 列）

提示和「查看错误」排在同一行，只有「查看错误」可点击。

```text
有 2 个任务失败。 查看错误
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Row>
      <Text>有 2 个任务失败。 </Text>
      <Button send="列出这两个失败任务的错误信息">查看错误</Button>
    </Row>
  );
}
```

## 参数

- `children: text | Span | FileLink`（最多 8000 字符）
- `variant?: "title" | "heading" | "body" | "muted" | "code"`
- `color?: string`

可搭配：[Span]、[FileLink]。

[Span]: Span.md
[FileLink]: FileLink.md
