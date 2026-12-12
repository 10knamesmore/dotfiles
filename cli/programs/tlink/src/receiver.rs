use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::time::timeout;
use uuid::Uuid;

use crate::{Action, Event, Link, Origin};

pub(crate) fn socket_dir(name: &str) -> Result<PathBuf> {
    let dir = std::env::home_dir()
        .context("missing home directory")?
        .join(".local/state/tlink")
        .join(name);
    DirBuilder::new().mode(0o700).recursive(true).create(&dir)?;
    Ok(dir)
}

pub(crate) fn socket_path(id: Uuid) -> Result<PathBuf> {
    Ok(socket_dir("receivers")?.join(format!("{}.sock", id.simple())))
}

/// One receiver serves all event links for its lifetime. Dropping it removes its socket.
pub struct Receiver {
    id: Uuid,
    origin: Origin,
    listener: UnixListener,
    path: PathBuf,
}

impl Receiver {
    pub async fn bind() -> Result<Self> {
        Self::bind_at(Origin::detect().await?)
    }

    pub fn bind_at(origin: Origin) -> Result<Self> {
        let id = Uuid::new_v4();
        let path = socket_path(id)?;
        let listener =
            UnixListener::bind(&path).with_context(|| format!("bind {}", path.display()))?;
        Ok(Self {
            id,
            origin,
            listener,
            path,
        })
    }

    pub fn id(&self) -> Uuid {
        self.id
    }

    pub fn link(&self, token: &str) -> Result<Link> {
        Ok(Link {
            origin: self.origin.clone(),
            action: Action::Event(Event::new(self.id, token)?),
        })
    }

    pub fn url_template(&self) -> String {
        self.origin
            .event_url(self.id, "{token}")
            .to_string()
            .replace("%7Btoken%7D", "{token}")
    }

    /// Acknowledges receipt of one valid event before returning it to the caller.
    pub async fn next(&mut self) -> Result<Event> {
        loop {
            let (mut stream, _) = self.listener.accept().await?;
            if let Ok(Ok(event)) =
                timeout(Duration::from_secs(3), read_event(&mut stream, self.id)).await
            {
                // The caller still receives the event if the sender disconnects before the ACK.
                let _ = stream.write_all(b"ok\n").await;
                return Ok(event);
            }
        }
    }
}

async fn read_event(stream: &mut UnixStream, id: Uuid) -> Result<Event> {
    let mut token = String::new();
    BufReader::new(stream.take(257))
        .read_line(&mut token)
        .await?;
    ensure!(token.pop() == Some('\n'), "incomplete event");
    Event::new(id, token)
}

impl Drop for Receiver {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
