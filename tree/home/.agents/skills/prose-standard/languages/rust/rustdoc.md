# Rust 类型、API 与 rustdoc

## 先看调用点

如果正确使用接口依赖读过一段注释，先找出其中可以交给类型系统保证的部分。单位可用 `Duration` 等领域类型表达；互斥状态可用携带各自数据的枚举；只能提交一次的草稿可让 `commit(self)` 取得所有权。把固定顺序封装在一次操作里，减少调用者必须协调的步骤。

例如，分批读取时用 `NonZeroUsize` 表达批量大小的限制。调用者在取得大小时处理零值，所有接收该类型的函数都能依赖这个保证。文档说明顺序和尾批行为，示例选一个无法整除的长度。

```rust
use std::num::NonZeroUsize;
use std::slice::Chunks;

/// 按输入顺序分批返回报表行，保留末尾不足一批的行。
///
/// # Examples
///
/// ```rust
/// use report::batches;
/// use std::num::NonZeroUsize;
///
/// let size = NonZeroUsize::new(2).unwrap();
/// for batch in batches(&[1, 2, 3], size) {
///     println!("{batch:?}");
/// }
/// // 依次输出 [1, 2] 和 [3]。
/// ```
pub fn batches<T>(rows: &[T], size: NonZeroUsize) -> Chunks<'_, T> {
    rows.chunks(size.get())
}
```

## 按 rustdoc 的阅读方式组织

`//!` 描述所在 crate 或模块，`///` 描述紧随其后的声明，`//` 解释局部实现。[rustdoc] 会在搜索结果和模块概览中复用首段。让首段能独立概括行为，空行后再补充调用条件、时序和副作用。引用相关类型或方法时用 `` [`Type::method`] ``，让读者直接跳到定义。

按实际行为选用章节：`# Examples` 展示调用与结果，`# Errors` 说明返回错误的条件和残留状态，`# Panics` 说明触发条件，`# Safety` 写清调用 `unsafe` 接口时要满足的前提。

[rustdoc 代码块] 默认按 Rust 处理。示例按所属 crate 的真实导入路径编写；图、终端输出和伪代码显式标注 `text`。涉及排版时查看生成页面，确认摘要、链接、缩进和图形在渲染后仍然正确。

[rustdoc]: https://doc.rust-lang.org/rustdoc/how-to-write-documentation.html
[rustdoc 代码块]: https://doc.rust-lang.org/rustdoc/write-documentation/documentation-tests.html
