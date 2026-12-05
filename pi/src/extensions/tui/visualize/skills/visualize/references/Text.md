# Text

按可用列数折行显示文字，默认 `body`。文字和插入的数字共同组成一段；标题、次要说明和代码样式由 `variant` 指定。

- `children: text`（最多 8000 字符）
- `variant?: "title" | "heading" | "body" | "muted" | "code"`
- `color?: "accent" | "muted" | "dim" | "success" | "warning" | "error"`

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
