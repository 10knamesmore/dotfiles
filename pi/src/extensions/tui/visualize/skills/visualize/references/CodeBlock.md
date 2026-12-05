# CodeBlock

展示可点击复制的代码，`code` 保留原有换行。`language` 为 `python`、`js`、`ts`、`bash`、`sql`、`yaml`、`json`、`go`、`rust` 时支持高亮，其他语言以纯文本显示。

- `code: string`（最多 30000 字符）
- `language?: string`
- `title?: string`

```visualize
function App({ width }) {
  return (
    <CodeBlock title="慢查询" language="sql"
      code={"SELECT path, duration_ms\nFROM requests\nORDER BY duration_ms DESC\nLIMIT 5;"} />
  );
}
```
