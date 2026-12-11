# Timeline

多条轨道共用横轴。`sequence` 按 `at` 从小到大等距排列不同位置；`time` 按 Unix 毫秒的实际间隔定位，刻度使用 UTC。`links` 的 `from` 和 `to` 引用事件 ID。`ranges` 使用与 `at` 相同的坐标，包含两端；省略 `track` 的范围覆盖所有轨道。`╰`、`╯` 标出真实端点，`‹`、`›` 表示范围延续到视窗外。

省略 `view` 时，标签能排下就显示详图，拥挤时增加 Braille 总览。也可指定 `overview` 只看总览、`detail` 只看详图，或 `both` 联动显示。点击总览定位，横拖选区，拖动视窗括线平移。

总览默认按每轨、每半字符统计事件数。要看业务量，给每个事件提供非负数值 `value`，例如处理行数，再传入 `overview={{ metric: "sum", unit: "行", thresholds: [10000, 12000, 14000] }}`。零值留空，正值至少画一个点；三个递增的正阈值是第 2、3、4 个点的下限，默认 `[2, 4, 8]`。悬停显示整格两个半字符的合计及单位。

`overview.categories` 按事件的 `tags` 着色。例如 `[{ tag: "补录", color: "warning" }, { tag: "实时", color: "accent" }]` 会在两类事件共占一格时使用排在前面的补录色。图例按声明顺序列出类别；悬停可读出该格采用的类别。

详图按需用两层排列标签，仍有重叠时用 `‹`、`›` 翻页。点击事件或其标签可高亮同 `group` 的事件；点击段名或括线高亮范围内的事件。

## 渲染效果（60 列）

「错误归一」与「边界测试」上下对齐。点击「开发与集成」，两条轨道上从位置 1 到 3 的四个节点变为实心。

```text
          0           1            2           3           4
                             覆盖跨块字符
                            test · 75d0a86
                               边界测试
                支持增量输入       │
               feat · 6c42e17      │
                  分块解码         │
解码分支              ○────────────○
          ╭───────────╯            ╰───────────╮
主线      ○────────────────────────○───────────○───────────○
          接口定稿             错误归一        │    发布 1.1
          v1.0 · 13a8df2     fix · 92b3e81    v1.1 · d21c7fa
          固定读取约定        统一错误码       │发布正式版本
                                           合入解码
                                        merge · af8c210
                                         启用新解码器
          ╰────────接口整理────────╯           ╰─发布验收──╯
                      ╰───────开发与集成───────╯
```

## JSX 示例

```visualize
function App({ width }) {
  return (
    <Timeline axis="sequence"
      tracks={[{id:"decoder",label:"解码分支"}, {id:"main",label:"主线"}]}
      events={[
        {id:"api",track:"main",at:0,name:"接口定稿",tags:["v1.0"],meta:"13a8df2",summary:"固定读取约定"},
        {id:"decode",track:"decoder",at:1,name:"分块解码",tags:["feat"],meta:"6c42e17",summary:"支持增量输入"},
        {id:"bounds",track:"decoder",at:2,name:"边界测试",tags:["test"],meta:"75d0a86",summary:"覆盖跨块字符"},
        {id:"errors",track:"main",at:2,name:"错误归一",tags:["fix"],meta:"92b3e81",summary:"统一错误码"},
        {id:"merge",track:"main",at:3,name:"合入解码",tags:["merge"],meta:"af8c210",summary:"启用新解码器"},
        {id:"release",track:"main",at:4,name:"发布 1.1",tags:["v1.1"],meta:"d21c7fa",summary:"发布正式版本"},
      ]}
      links={[{from:"api",to:"decode"}, {from:"bounds",to:"merge"}]}
      ranges={[
        {label:"接口整理",from:0,to:2}, {label:"开发与集成",from:1,to:3}, {label:"发布验收",from:3,to:4},
      ]}
    />
  );
}
```

## 参数

- `axis: "sequence" | "time"`
- `view?: "overview" | "detail" | "both"`
- `overview?: { metric?: "count" | "sum"; unit?: string; thresholds?: Array<number>; categories?: Array<{ tag: string; color: string }> }`
- `tracks: Array<{ id: string; label: string }>`（1–32 项）
- `events: Array<{ id: string; track: string; at: number; name: string; tags?: Array<string>; meta?: string; summary?: string; group?: string; value?: number }>`（1–20000 项）
- `links?: Array<{ from: string; to: string }>`（0–20000 项）
- `ranges?: Array<{ label: string; from: number; to: number; track?: string }>`
- `title?: string`
