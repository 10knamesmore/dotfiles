# 依赖选型

## 复用已有能力

先确认所需行为，再查仓库和标准库是否已有合适的实现。需要外部能力时，优先考虑成熟且有人维护的实现。路线不明确时，参考成熟产品或开源实现，核对它们解决的问题和运行条件是否与当前需求一致。

例如，CSV 导出要处理字段内的引号、逗号和换行。若仓库已有编码器，先核对它的转义和流式写入行为。复用它可以让不同导出入口遵循同一套格式规则。

## 比较长期成本

比较自己需要承担的实现、正确性验证和持续维护工作，以及引入依赖带来的升级、传递依赖、构建和平台成本。对当前决策有影响的事实，查项目文档、源码或发布记录确认。

例如，处理跨时区的历史日期需要持续更新时区数据，成熟实现的维护价值很大。给现有报表加一个固定格式的列名，用已有字符串操作就足够。

## 控制依赖范围

把第三方特有的类型、配置和错误处理留在使用它的模块内。根据调用者真正需要的操作设计接口，避免把整个第三方 API 逐项包装一遍。

例如，报表计算只提供名称和数量。CSV 模块使用 Python 标准库处理引号、逗号和换行，调用者只需传入文本流。

```python
import csv
from collections.abc import Iterable
from typing import TextIO


def write_report(output: TextIO, rows: Iterable[tuple[str, int]]) -> None:
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("name", "count"))
    writer.writerows(rows)
```

传入 `("Paris, France", 3)` 时，编码器会为含逗号的名称加上引号。写入文件时用 `open(path, "w", encoding="utf-8", newline="")`，把换行处理交给编码器。
