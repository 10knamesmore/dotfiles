# Button

`onClick` 执行本地 React 回调，`send` 向当前对话发送后续请求，`copyUrl` 复制链接。三种动作选一种；全部省略时，点击会发送按钮文字。

- `children: text`
- `onClick?: () => void`
- `send?: string`（最多 500 字符）
- `copyUrl?: string`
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
