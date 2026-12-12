# 类型与不变量

## 让非法状态无法表示

先写清哪些条件必须同时成立，再选择能表达这些约束的类型。用枚举表达互斥状态，把各状态独有的数据放进对应分支。用不同类型区分容易混用的标识、单位和权限。

例如，分开记录完成标志、可选路径和可选错误，可能同时填入成功路径和错误，也可能标记完成却两者都没填。用枚举把数据绑定到对应状态，成功分支就一定能取得路径。

```rust
enum Export {
    Running,
    Succeeded(std::path::PathBuf),
    Failed(std::io::Error),
}
```

## Parse, Don't Validate

在外部数据进入系统时解析并验证，把验证得到的事实保存在返回值里。限制构造和修改入口，使后续操作能依赖已建立的不变量。类型无法表达的条件，由掌握相关事实的模块检查，并说明调用方承担的前提。

例如，在入口把两个日期字符串解析为 `DateRange`。查询和导出都接收这个类型，模块外的调用者无法单独改写起始日或结束日。

```rust
use chrono::NaiveDate;

pub struct DateRange {
    start: NaiveDate,
    end: NaiveDate,
}

impl DateRange {
    pub fn parse(start: &str, end: &str) -> Result<Self, &'static str> {
        let start = start.parse().map_err(|_| "起始日格式错误")?;
        let end = end.parse().map_err(|_| "结束日格式错误")?;
        if start > end {
            return Err("起始日晚于结束日");
        }
        Ok(Self { start, end })
    }
}
```

## 区分内部约束和外部变化

遇到边界情况，先沿真实调用路径检查输入来源、构造方式和状态转换，确认场景能否发生。内部错误优先从产生非法状态的入口解决。外部条件可能随时变化，在实际操作处处理失败。

例如，类型能保证路径为绝对路径，文件却可能在检查后被删除。读取时处理文件系统返回的错误。若缺失文件可以表示空报表，需要先确认业务上允许这种解释，避免把读取失败当成有效数据。

确需额外的兼容、兜底或防御机制时，先和用户讨论具体场景及其对可观察行为的影响。
