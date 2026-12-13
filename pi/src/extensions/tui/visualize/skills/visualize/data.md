# 文件与实时数据

相对数据路径从会话工作目录 `cwd` 解析，包括在导入的组件里调用 Hook 时。单次分析可以直接用围栏里的数据。数据量大、需要重新提取或多人复查时，把数据和展示分开。

## 读取快照

`useJson(path)` 返回解析后的 JSON 值。假设 `timings.json` 内容为 `[{"service":"搜索","ms":210},{"service":"详情","ms":76}]`：

```visualize
function App() {
  const samples = useJson("timings.json");
  return <Table columns={["服务", "耗时 (ms)"]} rows={samples.map(s => [s.service, s.ms])} />;
}
```

`useFile(path)` 在组件中返回保留空白和换行的 UTF-8 文本。例如 `timings.tsv` 每行是服务名和毫秒数，以制表符分隔，无表头：

```visualize
function App() {
  const text = useFile("timings.tsv");
  const rows = text.split(/\r?\n/).filter(Boolean).map(line => {
    const [service, ms] = line.split("\t");
    return [service, Number(ms)];
  });
  return <Table columns={["服务", "耗时 (ms)"]} rows={rows} />;
}
```

两个 Hook 在挂载或路径变化时读取普通文件，单文件上限 4 MiB。点击、排序和调整宽度复用快照。

## 运行本地 JSX

把 `App` 保存为 `report.jsx` 后，在顶层 `visualize` 围栏里单独写这一行：

```visualize
useFile("report.jsx")
```

这种入口会编译并执行文件，只引用可信的 JSX。路径写成字符串字面量。会话保存围栏原文，恢复时重读外部 JSX 和数据，交互状态重置。需要重现时保留对应版本的文件，把选中对象 ID 等初始条件显式传入。

例如 `charts/Slow.jsx` 已经导出 `export default function Slow({ ms }) { return <Text>{ms} ms</Text>; }`，可在回复里组合它：

```visualize
import Slow from "./charts/Slow.jsx";
function App() {
  const [ms, setMs] = React.useState(210);
  return <Stack gap="s">
    <Slow ms={ms} />
    <Slider label="耗时 (ms)" min={0} max={500} value={ms} onChange={setMs} />
    <Button copy={JSON.stringify({ms})}>复制参数</Button>
  </Stack>;
}
```

静态导入写 `./` 或 `../` 及明确的 `.jsx`、`.js`、`.tsx`、`.ts` 后缀。内联入口从 `cwd` 解析，文件内从导入方目录解析。同一块按规范化路径去重，连同入口最多 32 份源码、合计 100,000 字符。不支持循环依赖、第三方包和动态导入。

## 跟踪文件更新

`useLiveFile(path)` 和 `useLiveJson(path)` 返回 `{ value, error }`。首次读取失败时 `value` 是 `undefined`，后续失败保留上次成功值。把错误和已有结果一起显示，更新成功后错误自动清除。单文件上限 4 MiB。例如 `progress.json` 中有 `{"done":12,"total":80}`：

```visualize
function App() {
  const { value, error } = useLiveJson("progress.json");
  return <Stack gap="s">
    {error && <Text color="warning">{error}</Text>}
    {value && <Metric label={error ? "上次读取的进度" : "已完成"} value={`${value.done} / ${value.total}`} />}
  </Stack>;
}
```

`useLog("build.log", { lines: 50, follow })` 的 `value` 是字符串数组。默认 200 行，可选 1–2,000 行，最多取文件末尾 256 KiB。`truncated` 提示有更早的内容未显示。用 [Checkbox] 控制 `follow`：默认跟随，关闭时保留当前片段，重新开启时读取最新尾部。快速追加或轮转可能略过中间记录。每块最多同时订阅 16 个来源。

## 跟随 Neovim

`useNvimLocation()` 返回 `{ path, line, modified, selection? }`，未配对、断开或 CLI 静态预览时为 `null`。与源码绝对路径比对，行号从 1 开始。`selection.kind` 为 `line`、`char` 或 `block`，后两种的 `start_col` 和 `end_col` 分别按字符列或虚拟列计算。

用 `Math.min` 和 `Math.max` 比较 `line` 与 `selection?.anchor ?? line`，得到包含两端的行区间，兼顾反向选择。按磁盘源码匹配时，`modified` 为真就只标出文件，避免用过期行号高亮符号。

默认只高亮，跳转用 [FileLink]。读者开启跟随后再把目标区域 ID 传给 `Viewport.follow`。手动浏览会暂停跟随，点 `Resume` 恢复。试用 `/visualize-gallery nvim`，或看[架构导览]中的完整例子。

[Checkbox]: references/Checkbox.md
[FileLink]: references/FileLink.md
[架构导览]: cookbook/architecture.md
