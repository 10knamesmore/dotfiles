---
name: prose-standard
description: 编写、修改或审查技术文档、代码注释、API 文档、Spec、prompt 和用户可见文本时，按读者任务选择内容、位置和格式。代码改动引入新语义或不变量时，用它判断哪些信息由类型、API 或注释表达。不用于日常对话。
---

# Prose Standard

让读者在自然会查找的位置，获得完成任务所需的信息。写之前先想清楚：读者从哪里进来，已经知道什么，看完要能做什么决定？

## 通用模块

每次完整读取以下模块，再读与任务相关的全部专项。路径相对于本目录，可并行读取。

| 模块 | 写作判断 |
| --- | --- |
| [读者与组织] | 信息放在哪里，怎样安排阅读顺序？ |
| [准确表达] | 哪些条件决定含义，哪些文字可以删？ |
| [格式] | 什么形式能让读者看清关系、查到答案？ |
| [示例] | 选什么输入，读者从结果能看出什么？ |

## 专项

| 场景 | 读取 |
| --- | --- |
| 代码注释、API 文档，或代码改动引入新语义、约束 | [接口注释]、[实现注释] |
| README、教程、操作或排障指南 | [教程与操作指南] |
| 命令、配置、协议或 API 的查阅资料 | [参考资料] |
| 解释原理、架构、Spec、ADR 或事故复盘 | [设计与决策] |
| 涉及 Rust | 另读 [Rust 类型、API 与 rustdoc] |

## 核对

按涉及的事实查定义、调用处、schema 或文档。涉及所有权、失败或持久化时，追到实际决定该行为的位置。审查时指出具体缺失、错误或歧义，以及它会影响读者的哪项判断。

编辑后从读者的入口复核：能否按说明完成任务，示例与实际行为是否一致，引用能否解析，排版在目标工具里是否可读。保留第三方原文、fixture、快照、录制输出和冻结历史；生成物从源头修改。

[读者与组织]: modules/organization.md
[准确表达]: modules/expression.md
[格式]: modules/formatting.md
[示例]: modules/examples.md
[接口注释]: comments/interfaces.md
[实现注释]: comments/implementation.md
[教程与操作指南]: documents/guides.md
[参考资料]: documents/reference.md
[设计与决策]: documents/design.md
[Rust 类型、API 与 rustdoc]: languages/rust/rustdoc.md
