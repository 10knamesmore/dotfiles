# Markdown

用 `text` 传入 Markdown，可写标题、加粗、斜体、行内代码、列表、引用、表格、代码块及分隔线。图片语法 `![说明](path "标题")` 独占一行时，按 Image 的方式显示本地图片或 data URI。

## 渲染效果（60 列）

```text
导出范围

• 包含当前筛选的记录
• 时间统一为 UTC
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Markdown text={"**导出范围**\n\n- 包含当前筛选的记录\n- 时间统一为 UTC"} />
  );
}
```

## 参数

- `text: string`（最多 30000 字符）
