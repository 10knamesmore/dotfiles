# Slider

单击轨道或按住左键拖动滑块，`onChange` 随数值变化触发。`min`、`max`、`step` 默认分别为 0、100、1；两个端点均可选。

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
