# RadioGroup

在一组选项中单选；`value` 对应一个选项，点击其他选项时 `onChange` 收到选中的字符串。选项随可用宽度换行。

## 渲染效果（60 列）

```text
服务
● 全部  ○ API  ○ Worker
```

## JSX 示例

```visualize
function App({ width }) {
  const [service, setService] = React.useState("全部");
  return (
    <RadioGroup label="服务" options={["全部", "API", "Worker"]}
      value={service} onChange={setService} />
  );
}
```

## 参数

- `label: string`
- `options: Array<string>`（1–1500 项）
- `value: string`
- `onChange: (value: string) => void`
