# Rust 闭包

设计事件处理接口时，先看创建回调的地方已经能拿到什么。把当时已知的目标和上下文捕获进闭包，参数只传事件发生时才有的数据。这样可以在调用点直接读到结果交给谁、接下来做什么。

## 一次完成：把会话交给回调

如果任务启动时只带 `SessionId`，完成后就得有人从 `sessions` 表里找出会话、调用 `on_done`、移除记录。若这次导出是会话的最后一项工作，可以让回调直接拥有会话。

```rust
use tokio::task::{JoinHandle, spawn_blocking};

struct Session {
    title: String,
}

impl Session {
    fn on_done(self, report: String) {
        println!("{}：{report}", self.title);
    }
}

fn start_export(
    rows: Vec<String>,
    on_done: impl FnOnce(String) + Send + 'static,
) -> JoinHandle<()> {
    spawn_blocking(move || {
        let report = rows.join(", ");
        on_done(report);
    })
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), tokio::task::JoinError> {
    let session = Session {
        title: "三月报表".into(),
    };
    let rows = vec!["上海".into(), "北京".into()];
    let task = start_export(rows, move |report| session.on_done(report));
    task.await
}
```

`start_export` 只知道如何生成报表和何时调用回调。`session.on_done` 消费 `self`，所以回调只能调用一次。它在工作线程上执行；如果只需把结果交回启动任务的代码，直接让 `JoinHandle` 返回报表即可。

## 连续事件：借用调用方的状态

同一次导入会多次收到行数据。解析器提供新行，调用方决定哪些行进入当前会话。只要回调在本次调用内用完，就能直接借用已有集合。

```rust
fn read_cities(input: &str, mut on_city: impl FnMut(&str, &str)) {
    for line in input.lines() {
        if let Some((area, city)) = line.split_once(':') {
            on_city(area, city);
        }
    }
}

fn main() {
    let region = "华东";
    let mut selected = Vec::new();
    let input = "华东:上海\n华北:北京\n华东:杭州";
    read_cities(input, |area, city| {
        if area == region {
            selected.push(city.to_owned());
        }
    });
    println!("{selected:?}");
}
```

闭包共享借用 `region`，独占借用 `selected`。`read_cities` 返回后，调用方就能直接读取筛选结果。若回调要长期保留，这份独占借用也会限制其他代码访问集合。

## 延后执行：返回绑定了目标的操作

预览窗口只需要反复显示指定行。创建窗口时就能把报表交给闭包，以后每次点击只传行号。即使用户切换了当前报表，旧窗口仍然显示打开时的内容。

```rust
fn open_preview(rows: Vec<String>) -> impl Fn(usize) {
    move |index| {
        if let Some(row) = rows.get(index) {
            println!("{row}");
        }
    }
}

fn main() {
    let march = open_preview(vec!["三月第一行".into(), "三月第二行".into()]);
    let april = open_preview(vec!["四月第一行".into()]);
    march(0);
    april(0);
    march(1);
}
```

`move` 决定闭包如何取得报表。调用时只读取报表，所以仍能实现 `Fn`。预览关闭、闭包释放时，报表随之释放。如果窗口需要反映后续修改，就要让它访问仍在更新的数据源。
