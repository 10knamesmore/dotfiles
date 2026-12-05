# Row

在一行内混排文字、数字和按钮，超出可用列数的部分会被裁切。可直接写文本子元素。

- `children?: Array<Text | Button>`（0–40 项）

可搭配：[Text]、[Button]。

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

[Text]: Text.md
[Button]: Button.md
