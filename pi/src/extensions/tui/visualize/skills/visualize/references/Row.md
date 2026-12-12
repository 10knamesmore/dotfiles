# Row

在一行内混排文字、数字、FileLink 和按钮，超出可用列数的部分会被裁切。可直接写文本子元素。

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

- `children?: Array<Text | Button | FileLink>`（0–40 项）

可搭配：[Text]、[Button]、[FileLink]。

[Text]: Text.md
[Button]: Button.md
[FileLink]: FileLink.md
