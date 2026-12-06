# NumberStepper

点击 `−` 或 `+` 调整数值，`onChange` 收到新值。`min`、`max`、`step` 默认分别为 0、100、1；支持小数步长，到达端点后该方向停用。

- `label: string`
- `value: number`
- `onChange: (value: number) => void`
- `min?: number`
- `max?: number`
- `step?: number`

```visualize
function App({ width }) {
  const [threshold, setThreshold] = React.useState(0.5);
  return (
    <Stack gap="s">
      <NumberStepper label="阈值" min={0} max={1} step={0.05}
        value={threshold} onChange={setThreshold} />
      <Slider label="阈值" min={0} max={1} step={0.05}
        value={threshold} onChange={setThreshold} />
    </Stack>
  );
}
```
