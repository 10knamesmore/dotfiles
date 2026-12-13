use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use tlink::Origin;
use tokio::{
    net::UnixStream,
    process::Child,
    sync::oneshot,
    time::{sleep, timeout},
};
use uuid::Uuid;

use crate::{
    instance::{Instance, socket_dir},
    rpc, window,
};

pub struct Target {
    pub session: Uuid,
    pub surface: Uuid,
    pub origin: Origin,
}

struct Forward {
    child: Child,
    path: PathBuf,
}

impl Forward {
    fn start(host: &str, block: &str, remote: &Path) -> Result<Self> {
        let path = socket_dir()?.join(format!("{}.sock", Uuid::new_v4().simple()));
        let spec = format!("{}:~/{}", path.display(), remote.display());
        let child = tlink::rex_client(Some(host))
            .args(["forward", "new", "-s", block, "-L", &spec])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("start rex forward")?;
        Ok(Self { child, path })
    }

    async fn connect(&mut self) -> Result<UnixStream> {
        loop {
            if let Some(status) = self.child.try_wait()? {
                bail!("rex forward exited with {status}");
            }
            match UnixStream::connect(&self.path).await {
                Ok(stream) => return Ok(stream),
                Err(err)
                    if matches!(
                        err.kind(),
                        ErrorKind::NotFound | ErrorKind::ConnectionRefused
                    ) =>
                {
                    sleep(Duration::from_millis(30)).await;
                }
                Err(err) => return Err(err.into()),
            }
        }
    }

    async fn close(mut self) {
        if let Some(pid) = self.child.id() {
            // SIGINT lets Rex release the tunnel block before the client exits.
            // SAFETY: the child has not been reaped and owns this PID.
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGINT) };
            if timeout(Duration::from_secs(5), self.child.wait())
                .await
                .is_err()
            {
                let _ = self.child.kill().await;
            }
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

impl Target {
    async fn host(&self) -> Result<Option<String>> {
        match &self.origin {
            Origin::Rex { endpoint, .. } => {
                timeout(Duration::from_secs(10), tlink::rex_host(endpoint))
                    .await
                    .context("Rex host lookup timed out")?
            }
            Origin::Local => Ok(None),
            _ => bail!("unsupported origin"),
        }
    }

    async fn connect(
        &self,
        host: Option<&str>,
        forward: &mut Option<Forward>,
    ) -> Result<UnixStream> {
        let path = PathBuf::from(format!(".local/state/pi-surface/{}.sock", self.session));
        if let (Some(host), Origin::Rex { block, .. }) = (host, &self.origin) {
            return forward
                .insert(Forward::start(host, block, &path)?)
                .connect()
                .await;
        }
        let local = std::env::home_dir()
            .context("missing home directory")?
            .join(path);
        UnixStream::connect(&local)
            .await
            .with_context(|| format!("connect {}", local.display()))
    }

    async fn session(&self, host: Option<&str>, forward: &mut Option<Forward>) -> Result<()> {
        let stream = timeout(Duration::from_secs(15), self.connect(host, forward))
            .await
            .context("Pi connection timed out")??;
        rpc::run(stream, self.session, self.surface).await
    }
}

pub async fn run(target: Target, mut quit: oneshot::Receiver<()>) {
    let (host, instance, listener) = loop {
        let claim = async {
            // Local Rex and origin=local share a host. Remote blocks and endpoint
            // aliases of the same configured Rex host share the same window.
            let host = target.host().await?;
            let identity = host
                .as_ref()
                .map_or_else(|| "local".to_owned(), |h| format!("rex:{h}"));
            let key = Uuid::new_v5(
                &target.session,
                format!("{}:{identity}", target.surface).as_bytes(),
            );
            let Some((instance, listener)) = Instance::open(key).await? else {
                return Ok::<_, anyhow::Error>(None);
            };
            Ok(Some((host, instance, listener, key)))
        };
        let result = tokio::select! {
            _ = &mut quit => return,
            result = claim => result,
        };
        match result {
            Ok(Some((host, instance, listener, key))) => {
                window::post(move |ui| ui.claimed(key));
                break (host, instance, listener);
            }
            Ok(None) => {
                window::post(|ui| ui.close());
                return;
            }
            Err(error) => {
                window::post(move |ui| ui.disconnected(format!("{error:#}")));
                tokio::select! {
                    _ = &mut quit => return,
                    _ = sleep(Duration::from_secs(2)) => {}
                }
            }
        }
    };
    let focus = async {
        while listener.accept().await.is_ok() {
            window::deliver(|ui| ui.activate()).await;
        }
    };
    tokio::pin!(focus);
    loop {
        // Keep ownership outside the cancellable connect/hello/read loop.
        let mut forward = None;
        let result = tokio::select! {
            _ = &mut quit => None,
            _ = &mut focus => None,
            result = target.session(host.as_deref(), &mut forward) => Some(result),
        };
        if result.is_none() {
            drop(instance);
            if let Some(forward) = forward {
                forward.close().await;
            }
            return;
        }
        if let Some(Err(error)) = result {
            window::post(move |ui| ui.disconnected(format!("{error:#}")));
        }
        if let Some(forward) = forward {
            forward.close().await;
        }
        tokio::select! {
            _ = &mut quit => break,
            _ = &mut focus => break,
            _ = sleep(Duration::from_secs(2)) => {}
        }
    }
}
