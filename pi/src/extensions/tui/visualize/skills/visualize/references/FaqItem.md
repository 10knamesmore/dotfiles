# FaqItem

`question` 用作可展开的标题，`answer` 支持 Markdown。

放入：[Faq] 的 `children`。

- `question: string`
- `answer: string`（最多 4000 字符）

```visualize
function App({ width }) {
  return (
    <Faq firstOpen>
      <FaqItem question="备份保留多久？" answer="每日备份保留 **7 天**。" />
      <FaqItem question="去哪里找备份？" answer="在设置中打开 **存储 → 备份**。" />
    </Faq>
  );
}
```

[Faq]: Faq.md
