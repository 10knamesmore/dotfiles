# Rust 哈希容器

默认使用 `rustc_hash` 的 `FxHashMap` 和 `FxHashSet`。只有明确证据表明此处必须使用标准库默认哈希器时才例外，例如外部接口的签名固定要求 `std::collections::HashMap<K, V>`，且无法指定其他哈希器。

```rust
use rustc_hash::{FxHashMap, FxHashSet};

#[derive(Default)]
pub struct ReportIndex {
    pub titles: FxHashMap<u64, String>,
    pub pinned: FxHashSet<u64>,
}
```
