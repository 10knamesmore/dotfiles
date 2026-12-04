---
name: visualize
description: 在 Pi 回复里用 React JSX 绘制终端图表、编写本地交互组件或用 useJson 读取数据时查阅。需要查看网页实际布局时使用 HTML。
---

在 Pi 回复的顶层 `visualize` 围栏中定义 `App`。`React` 和[终端组件](references/jsx.md)可直接使用。自定义函数组件可以组合这些组件；用 `React.useState` 保存块内交互状态，用 `App({ width })` 的可用列数调整布局。

```visualize
function App() {
  const [count, setCount] = React.useState(0);
  return <Stack>
    <Text>已选 {count} 项</Text>
    <Button onClick={() => setCount(n => n + 1)}>增加</Button>
  </Stack>;
}
```

`useJson(path)` 在组件挂载或路径变化时读取本地 JSON，直接返回解析值。相对路径从 Pi 会话工作目录解析。点击、排序和调整宽度复用快照，恢复会话时重新读取。比如文件内容为 `[{"name":"api","ms":28}]`：

```visualize
function App() {
  const rows = useJson("timings.json");
  return <Table columns={["服务", "耗时 (ms)"]} rows={rows.map(r => [r.name, r.ms])} />;
}
```

按用户要看清的内容选择组件：

- **顺序与结构**：谁在什么时候调用谁，用 `SequenceDiagram`；步骤怎样分支、模块如何依赖，用 `Dag`。服务部署与连接用 `InfraMap`，数据实体与字段关系用 `Erd`。
- **比较与数据**：逐项比较方案或查具体值，用 `Table`；比较数量用 `BarChart`，观察随时间的变化用 `LineChart`。

沿用 Pi 主题，用中文标注，只保留回答当前问题需要的节点、连线和数据。图旁用一两句话指出值得看的位置或结论。需要补充局部细节时用 `Tooltip`；需要用户指出具体节点或单元格时，提示点击 `[ notes ]` 批注。`Button` 可发起后续请求；选项需要结合图表判断时用 `Choice`，由用户点击 `Send answers` 提交，单独收集决定用 `ask_user_questions`。

## HTML

需要查看真实网页的颜色、间距、布局或视觉状态时，用实际名称和数据制作桌面端 dark theme HTML。macOS 用 `open`、Linux 用 `xdg-open` 打开；需要检查页面或继续交互时，先读取 `browser-use` skill。
