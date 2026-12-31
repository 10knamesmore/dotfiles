# 架构导览：从一个问题走到源码

**例子：Dag、Erd 和 InfraMap 共用哪些绘图代码？** 如果把 `visualize/src` 的 import 都放进一张依赖图，读者得沿着几十个文件自己找答案。甚至只看 `layeredDiagram.ts` 的上游也会误判：[InfraMap 的导入]只取类型，它自己[按区域摆放节点]。

先给出可以核实的结论：Dag 和 Erd 共用分层布局，InfraMap 自己布局。两条路径最后都调用 `drawWires`。如果读者只问共性，一张对照表就够了：

| 图       | 节点位置由谁决定    | 画连线的调用处         |
| -------- | ------------------- | ---------------------- |
| Dag      | [分层布局入口][Dag] | [共享布局的 drawWires] |
| Erd      | [分层布局入口][Erd] | [共享布局的 drawWires] |
| InfraMap | [按区域摆放节点]    | [分区布局的 drawWires] |

如果读者还想跟源码，打开[可运行的双区画布]。它把「谁调用布局」和「谁调用画线」分开，区域标题和位置始终不变。下面是制作这份导览的工作流。

## 1. 确定入口和箭头的含义

从用户指定的行为、模块或文件开始。用户说「这里」时，按 `nvim-use` skill 读取配对窗口、光标和选区，注意未保存的 buffer。没有配对时可按目标文件或工作区查找 Neovim 实例；只需要磁盘源码时直接读取已知路径。

| 要回答的问题                 | 取证方法                                                            | 图里能说什么                                                   |
| ---------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| 由哪些部分组成？             | `rg` 找入口和注册处，`read` 核对职责、状态归属和边界                | 用分区表示归属，标题说明范围；模块总览用模块名，局部再展开函数 |
| 哪些文件直接依赖它？         | Tree-sitter 批量提取 import，再按项目规则解析目标                   | 区分类型导入、值导入和重新导出；未解析的目标单独说明           |
| 谁调用这个函数？             | 语法树找候选位置；读调用点，用 LSP 或编译器消除别名、重载、同名歧义 | 箭头从调用方指向被调方；引用可能只传递了函数值                 |
| 这次请求实际上走过哪条路径？ | 检查同一次执行的日志、trace 或调试记录                              | 箭头按已观察的调用画；只有控制流证据时，写明沿哪个分支推演     |

借用 [C4 的图示建议]：让范围、元素职责和关系方向脱离正文也能读懂。`Dag` 的边是 ID 对，图旁可以统一注明「A → B 表示 A 直接调用 B」。要讲返回值、分支或先后，另开[时序图][路径与状态]。如果有环，保留回路，或折叠互相依赖的模块并注明内部关系。

## 2. 让工具生成重复的事实

少量调用直接读源码。需要批量找位置时，在 `python_repl` 里针对当前语言查询。例如从 dotfiles 根目录运行下面的 TypeScript 示例。它只取四个已选文件中，直接用标识符调用两个目标函数的位置。

```python
from pathlib import Path
from tree_sitter import Query, QueryCursor
from tree_sitter_language_pack import get_language, get_parser
import json

root = Path("pi/src/extensions/tui/visualize/src/diagram")
parser = get_parser("typescript")
query = Query(
    get_language("typescript"), "(call_expression function: (identifier) @fn)"
)
sites = []
for name in ["dag", "erd", "layeredDiagram", "infra"]:
    text = (root / f"{name}.ts").read_bytes()
    tree = parser.parse(text)
    for _, match in QueryCursor(query).matches(tree.root_node):
        fn = match["fn"][0]
        if fn.text in (b"layeredDiagram", b"drawWires"):
            sites.append(
                [name, fn.text.decode(), text.count(b"\n", 0, fn.start_byte) + 1]
            )
print(json.dumps(sites))
```

这里匹配的是拼写。对照定义和导入确认目标；方法调用、别名和动态分派需要另外查。配对后可用 `editor.lsp.clients()` 检查工作区、编码和能力，再用 `editor.lsp.request()` 查询 `textDocument/definition`。支持 [Call Hierarchy] 时，先 `textDocument/prepareCallHierarchy`，再按需查询 `callHierarchy/incomingCalls` 或 `callHierarchy/outgoingCalls`。保留原始 `item`，两种结果里的 `fromRanges` 都指向调用方。LSP 行号从 0 开始，`FileLink` 从 1 开始；字符列按 client 编码转换。

本例得到 5 个调用点，其中 Erd 在[正常尝试][Erd]和[回退尝试]各有一处。画图按调用文件与目标合成 4 条边，详情保留 5 个位置。每个调用点都可以点开验证。不要把静态调用点数当作执行次数。

## 3. 安排画布和联动

在 dotfiles 根目录预览：

```bash
visualize-preview --width 60 pi/src/extensions/tui/visualize/skills/visualize/cookbook/architecture.jsx
```

- **全景**：画布上方保留共性和例外。两个 [Frame] 分别回答一个问题，宽屏从左向右，窄屏从上到下。
- **局部**：点标题放大，[Level] 从调用点计数换成调用关系，再显示每个调用点。用同一批 `sites` 生成节点、边、详情和源码位置。若只放得下半张图，提高切换阈值或减小局部范围。
- **源码**：节点链接到调用处或定义，详情列出其余调用处。用 `useNvimLocation()` 高亮光标或选区命中的位置；一个文件属于多个区域时，优先按行定位。未保存时只标文件。跟随由读者开启，手动平移后用 `Resume` 恢复。

示例内嵌了核对过的源码位置快照。源码修改后重新提取 `sites`，复核[分层布局定义]和[绘线定义]。持续迭代时可把结果写入本次分析的 JSON，让 `useLiveJson` 订阅；更新由提取程序触发，光标移动只改变高亮。详见[文件与实时数据]。也可在 Pi 运行 `/visualize-gallery nvim` 体验另一种布局。

[InfraMap 的导入]: ../../../src/diagram/infra.ts#L7
[按区域摆放节点]: ../../../src/diagram/infra.ts#L248
[Dag]: ../../../src/diagram/dag.ts#L131
[Erd]: ../../../src/diagram/erd.ts#L188
[回退尝试]: ../../../src/diagram/erd.ts#L199
[共享布局的 drawWires]: ../../../src/diagram/layeredDiagram.ts#L291
[分区布局的 drawWires]: ../../../src/diagram/infra.ts#L384
[分层布局定义]: ../../../src/diagram/layeredDiagram.ts#L340
[绘线定义]: ../../../src/diagram/wires.ts#L61
[可运行的双区画布]: architecture.jsx
[C4 的图示建议]: https://c4model.com/diagrams/notation
[Call Hierarchy]: https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#textDocument_prepareCallHierarchy
[Frame]: ../references/Frame.md
[Level]: ../references/Level.md
[路径与状态]: process.md
[文件与实时数据]: ../data.md
