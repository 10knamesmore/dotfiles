# Rust 会话与消息

## 用句柄定位会话，用一次性通道回复请求

多个调用方持续操作同一会话时，可以让任务独占会话状态。`SessionHandle` 持有该任务的 `mpsc` 发送端，每次查询单独创建 `oneshot`。调用方通过句柄选定会话，任务通过消息里的 `reply` 找到等待本次结果的人。

```rust
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

enum Command {
    Append(String),
    RowCount(oneshot::Sender<usize>),
}

#[derive(Clone)]
struct SessionHandle {
    commands: mpsc::Sender<Command>,
}

impl SessionHandle {
    async fn append(&self, row: String) -> Result<()> {
        self.commands.send(Command::Append(row)).await?;
        Ok(())
    }

    async fn row_count(&self) -> Result<usize> {
        let (reply, response) = oneshot::channel();
        self.commands.send(Command::RowCount(reply)).await?;
        Ok(response.await?)
    }
}

fn open_session() -> (SessionHandle, JoinHandle<Vec<String>>) {
    let (commands, inbox) = mpsc::channel(8);
    let task = tokio::spawn(collect_rows(inbox));
    (SessionHandle { commands }, task)
}

async fn collect_rows(mut inbox: mpsc::Receiver<Command>) -> Vec<String> {
    let mut rows = Vec::new();
    while let Some(command) = inbox.recv().await {
        match command {
            Command::Append(row) => rows.push(row),
            Command::RowCount(reply) => {
                let _ = reply.send(rows.len());
            }
        }
    }
    rows
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let (session, task) = open_session();
    session.append("第一行".into()).await?;
    println!("已收集 {} 行", session.row_count().await?);
    drop(session);
    println!("{:?}", task.await?);
    Ok(())
}
```

进度页放弃等待时，本次回复可能发送失败，收集任务仍可继续。这里最后一个句柄释放、队列排空后，任务返回所有报表行。若进度页需要持有句柄直到导出完成，就要用独立的结束信号，否则双方会互相等待。

外部入口只有会话 ID 时，可在入口维护 `FxHashMap<SessionId, SessionHandle>`。表里的句柄也持有发送端。若依靠通道关闭来结束任务，先移除对应条目，再等待任务退出。
