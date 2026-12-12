use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::process::Child;
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::Origin;
use crate::receiver::{socket_dir, socket_path};
use crate::terminal::{rex_client, rex_host};

struct Forward {
    child: Child,
    path: PathBuf,
}

impl Forward {
    fn start(host: &str, block: &str, receiver: Uuid) -> Result<Self> {
        let path = socket_dir("forwards")?.join(format!("{}.sock", Uuid::new_v4().simple()));
        let spec = format!(
            "{}:~/.local/state/tlink/receivers/{}.sock",
            path.display(),
            receiver.simple()
        );
        let child = rex_client(Some(host))
            .args(["forward", "new", "-s", block, "-L", &spec])
            .spawn()?;
        Ok(Self { child, path })
    }

    async fn connect(&mut self) -> Result<UnixStream> {
        loop {
            if let Some(status) = self.child.try_wait()? {
                bail!("rex forward exited with {status}");
            }
            match UnixStream::connect(&self.path).await {
                Ok(stream) => return Ok(stream),
                Err(e)
                    if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) =>
                {
                    sleep(Duration::from_millis(10)).await;
                }
                Err(e) => return Err(e.into()),
            }
        }
    }

    async fn close(mut self) {
        if let Some(id) = self.child.id() {
            // SIGINT lets Rex close its tunnel block on the server.
            let _ = kill(Pid::from_raw(id as i32), Signal::SIGINT);
            if timeout(Duration::from_secs(5), self.child.wait())
                .await
                .is_err()
            {
                let _ = self.child.kill().await;
            }
        }
        let _ = std::fs::remove_file(self.path);
    }
}

pub(crate) struct Destination {
    path: PathBuf,
    remote: Option<(String, String)>,
    receiver: Uuid,
    forward: Option<Forward>,
}

impl Destination {
    pub async fn resolve(origin: Origin, receiver: Uuid) -> Result<Self> {
        let remote = match origin {
            Origin::Rex { endpoint, block } => rex_host(&endpoint).await?.map(|host| (host, block)),
            _ => None,
        };
        Ok(Self {
            path: socket_path(receiver)?,
            remote,
            receiver,
            forward: None,
        })
    }

    async fn connect(&mut self) -> Result<UnixStream> {
        let Some((host, block)) = &self.remote else {
            return connect_local(&self.path).await;
        };
        if let Some(forward) = &mut self.forward
            && forward.child.try_wait()?.is_some()
        {
            self.forward.take().unwrap().close().await;
        }
        if self.forward.is_none() {
            self.forward = Some(Forward::start(host, block, self.receiver)?);
        }
        self.forward.as_mut().unwrap().connect().await
    }

    pub async fn send(&mut self, token: &str) -> Result<()> {
        let mut stream = timeout(Duration::from_secs(15), self.connect())
            .await
            .context("timed out establishing tlink connection")??;
        // Rex can bind the local socket before the first remote connection is ready.
        // Never replay a write after an ACK timeout: the receiver may already have accepted it.
        let deadline = Duration::from_secs(if self.remote.is_some() { 20 } else { 5 });
        timeout(deadline, async {
            stream.write_all(format!("{token}\n").as_bytes()).await?;
            let mut ack = [0; 3];
            stream
                .read_exact(&mut ack)
                .await
                .context("event not acknowledged; receiver may have closed")?;
            ensure!(&ack == b"ok\n", "invalid event acknowledgement");
            Ok(())
        })
        .await
        .context("event acknowledgement timed out")?
    }

    pub async fn close(&mut self) {
        if let Some(forward) = self.forward.take() {
            forward.close().await;
        }
    }
}

async fn connect_local(path: &Path) -> Result<UnixStream> {
    UnixStream::connect(path)
        .await
        .context("tlink receiver unavailable")
}
