# Rust 抽象

## 谁决定事件发生时的行为

设计 `on_*` 接口时，优先让调用方提供回调。模块决定何时触发、提供哪些上下文、如何使用结果。调用方增加一种处理方式时，只需改动自己的调用点。多个独立实现需要共同遵循一组操作约定时，优先复用已有 trait，必要时再定义领域 trait。

例如，导入报表时，只有同一份报表已存在才需要解决冲突。调用方可以保留旧内容、采用新内容，或按自己的规则合并两份报表。

```rust
pub fn import_report<T>(
    existing: Option<T>,
    incoming: T,
    on_conflict: impl FnOnce(T, T) -> T,
) -> T {
    match existing {
        Some(current) => on_conflict(current, incoming),
        None => incoming,
    }
}

fn main() {
    let rows = import_report(Some(vec![1, 2]), vec![3], |mut current, incoming| {
        current.extend(incoming);
        current
    });
    println!("{rows:?}");
}
```

## 个人偏好：策略名称与实现写在同一处

当调用方只需从一组内置行为中选择时，优先用私有函数指针字段封装策略，用 `pub const` 关联常量公开各个选项。把实现直接写在常量定义里，让读者从调用处对 `KEEP_EXISTING` 执行一次 `gd` 就能看到保留的是哪个值。

```rust
mod reports {
    pub struct ConflictPolicy<T> {
        resolve: fn(T, T) -> T,
    }

    impl<T> ConflictPolicy<T> {
        pub const KEEP_EXISTING: Self = Self {
            resolve: |current, _| current,
        };

        pub const REPLACE: Self = Self {
            resolve: |_, incoming| incoming,
        };
    }

    pub fn import_report<T>(existing: Option<T>, incoming: T, policy: ConflictPolicy<T>) -> T {
        match existing {
            Some(current) => (policy.resolve)(current, incoming),
            None => incoming,
        }
    }
}

fn main() {
    use reports::{ConflictPolicy, import_report};

    for policy in [ConflictPolicy::KEEP_EXISTING, ConflictPolicy::REPLACE] {
        let rows = import_report(Some(vec![1, 2]), vec![3], policy);
        println!("{rows:?}");
    }
}
```

模块外的调用方只能选用公开的策略。需要开放自定义行为时，再提供 `ConflictPolicy::custom` 构造器。若回调需要捕获调用方的环境，优先沿用前面的闭包接口。

## 需要穷举决策结果时用 enum

例如，判断依据由调用方决定，但模块要记录每次决策并统一执行保留或替换。让 `on_conflict` 的签名为 `FnOnce(&T, &T) -> ConflictDecision`，模块保留两份数据的所有权，并能逐项匹配结果。

```rust
pub enum ConflictDecision {
    KeepExisting,
    Replace,
}
```
