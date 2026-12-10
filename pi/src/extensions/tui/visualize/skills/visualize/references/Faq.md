# Faq

按问题展开或折叠答案；加 `firstOpen` 可在初始视图展开第一项。

## 渲染效果（60 列）

```text
▾ 备份保留多久？
  每日备份保留 7 天。
▸ 去哪里找备份？
```

## JSX 示例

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

## 参数

- `children: Array<FaqItem>`（1–30 项）
- `firstOpen?: boolean`

可搭配：[FaqItem]。

[FaqItem]: FaqItem.md
