use std::time::Duration;

use anyhow::Result;
use rustc_hash::FxHashMap;
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::timeout;
use uuid::Uuid;

use crate::terminal::open_file;
use crate::transport::Destination;
use crate::{Action, Link, Origin};

/// Opens a file, waits for an event acknowledgement, or starts Pi Surface on macOS.
/// For a Surface, success means the client started; the window may not be open yet.
pub async fn open(link: Link) -> Result<()> {
    match link.action {
        Action::OpenFile(file) => open_file(link.origin, file).await,
        Action::Event(event) => {
            let mut destination = Destination::resolve(link.origin, event.receiver).await?;
            let result = destination.send(&event.token).await;
            destination.close().await;
            result
        }
        Action::Surface { .. } => open_surface(&link),
    }
}

#[cfg(target_os = "macos")]
fn open_surface(link: &Link) -> Result<()> {
    use std::process::Stdio;

    use anyhow::Context;
    use tokio::process::Command;

    let exe = std::env::home_dir()
        .context("missing home directory")?
        .join(".local/bin/pi-surface");
    let mut child = Command::new(&exe)
        .arg(link.to_url()?.as_str())
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("start {}", exe.display()))?;
    // Reap children while Tlink.app is running, without tying their lifetime to the app.
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn open_surface(_: &Link) -> Result<()> {
    anyhow::bail!("open Pi Surface links on macOS")
}

async fn deliver(origin: Origin, receiver: Uuid, mut requests: mpsc::UnboundedReceiver<String>) {
    let mut destination = None;
    loop {
        let token = match timeout(Duration::from_secs(90), requests.recv()).await {
            Ok(Some(token)) => token,
            Ok(None) => break,
            Err(_) => {
                requests.close();
                match requests.recv().await {
                    Some(token) => token,
                    None => break,
                }
            }
        };
        if destination.is_none() {
            match Destination::resolve(origin.clone(), receiver).await {
                Ok(target) => destination = Some(target),
                Err(error) => {
                    eprintln!("tlink: {error:#}");
                    continue;
                }
            }
        }
        let target = destination.as_mut().unwrap();
        if let Err(error) = target.send(&token).await {
            eprintln!("tlink: {error:#}");
            target.close().await;
            destination = None;
        }
    }
    if let Some(mut target) = destination {
        target.close().await;
    }
}

/// Receivers have independent queues. Closing the input drains outstanding requests and tunnels.
pub async fn dispatch(mut input: mpsc::UnboundedReceiver<String>) {
    let mut queues = FxHashMap::<_, mpsc::UnboundedSender<String>>::default();
    let mut tasks = JoinSet::new();
    loop {
        let raw = tokio::select! {
            request = input.recv() => match request {
                Some(raw) => raw,
                None => break,
            },
            _ = tasks.join_next(), if !tasks.is_empty() => {
                queues.retain(|_, queue| !queue.is_closed());
                continue;
            }
        };
        let link = match Link::parse(&raw) {
            Ok(link) => link,
            Err(error) => {
                eprintln!("tlink: {error:#}");
                continue;
            }
        };
        match link.action {
            Action::OpenFile(_) | Action::Surface { .. } => {
                tasks.spawn(async move {
                    if let Err(error) = open(link).await {
                        eprintln!("tlink: {error:#}");
                    }
                });
            }
            Action::Event(event) => {
                let key = (link.origin, event.receiver);
                if let Some(queue) = queues.get(&key)
                    && queue.send(event.token.clone()).is_ok()
                {
                    continue;
                }
                let (tx, rx) = mpsc::unbounded_channel();
                let _ = tx.send(event.token);
                tasks.spawn(deliver(key.0.clone(), key.1, rx));
                queues.insert(key, tx);
            }
        }
    }
    drop(queues);
    while tasks.join_next().await.is_some() {}
}
