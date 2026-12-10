# CodeBlock

展示可点击复制的代码，`code` 保留原有换行。`language` 为 `python`、`js`、`ts`、`bash`、`sql`、`yaml`、`json`、`go`、`rust` 时支持高亮，其他语言以纯文本显示。

## 渲染效果（60 列）

```text
╭─ 慢查询 · sql ───────────────────────────────────-[copy]-╮
│ SELECT path, duration_ms                                 │
│ FROM requests                                            │
│ ORDER BY duration_ms DESC                                │
│ LIMIT 5;                                                 │
╰──────────────────────────────────────────────────────────╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <CodeBlock title="慢查询" language="sql"
      code={"SELECT path, duration_ms\nFROM requests\nORDER BY duration_ms DESC\nLIMIT 5;"} />
  );
}
```

## 参数

- `code: string`（最多 30000 字符）
- `language?: string`
- `title?: string`
