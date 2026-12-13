# Button

`onClick` 执行本地回调，`send` 发送后续请求，`copy` 原样复制文本，`copyUrl` 复制链接。只选一种动作；全部省略时，点击会发送按钮文字。

## 渲染效果（60 列）

切换筛选条件后，复制按钮导出当前设置。只有「请分析」会把请求发到对话里。

```text
[✓] 只看失败
-[复制 JSON]- -[请分析]-
```

## JSX 示例

```visualize
function App({ width }) {
  const [failed, setFailed] = React.useState(true);
  return (
    <Stack gap="s">
      <Checkbox label="只看失败" checked={failed} onChange={setFailed} />
      <Stack direction="row" wrap gap="s">
        <Button copy={JSON.stringify({ failed }, null, 2)}>复制 JSON</Button>
        <Button send={failed ? "分析失败任务" : "分析全部任务"}>请分析</Button>
      </Stack>
    </Stack>
  );
}
```

## 参数

- `children: text`
- `onClick?: () => void`
- `send?: string`（最多 500 字符）
- `copy?: string`（最多 30000 字符）
- `copyUrl?: string`
- `color?: string`
