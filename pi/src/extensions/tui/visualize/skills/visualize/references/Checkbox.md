# Checkbox

点击标记或文字切换勾选。`checked` 决定显示状态，`onChange` 将新的布尔值传给回复块。

## 渲染效果（60 列）

```text
[ ] 只看失败
```

## JSX 示例

```visualize
function App({ width }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <Checkbox label="只看失败" checked={failed} onChange={setFailed} />
  );
}
```

## 参数

- `label: string`
- `checked: boolean`
- `onChange: (value: boolean) => void`
