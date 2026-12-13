use std::fs::{self, File, TryLockError};
use std::io::ErrorKind;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Result, bail, ensure};
use tokio::net::{UnixListener, UnixStream};
use uuid::Uuid;

/// Keep the address below macOS's 104-byte sun_path, even with a long HOME.
pub fn socket_dir() -> Result<PathBuf> {
    // SAFETY: geteuid takes no arguments and cannot fail.
    let uid = unsafe { libc::geteuid() };
    let dir = PathBuf::from(format!("/tmp/pi-surface-{uid}"));
    if let Err(error) = fs::DirBuilder::new().mode(0o700).create(&dir)
        && error.kind() != ErrorKind::AlreadyExists
    {
        return Err(error.into());
    }
    let meta = dir.symlink_metadata()?;
    ensure!(
        meta.is_dir() && meta.uid() == uid && meta.mode() & 0o777 == 0o700,
        "{} must be a private directory owned by the current user",
        dir.display()
    );
    Ok(dir)
}

pub struct Instance {
    _lock: File,
    socket: PathBuf,
}

impl Instance {
    pub async fn open(key: Uuid) -> Result<Option<(Self, UnixListener)>> {
        let socket = socket_dir()?.join(key.simple().to_string());
        let lock = File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(socket.with_extension("lock"))?;
        // A simultaneous launch can acquire the lock just before bind().
        for _ in 0..100 {
            match lock.try_lock() {
                Ok(()) => {
                    let instance = Self {
                        _lock: lock,
                        socket,
                    };
                    let _ = fs::remove_file(&instance.socket);
                    let listener = UnixListener::bind(&instance.socket)?;
                    return Ok(Some((instance, listener)));
                }
                Err(TryLockError::WouldBlock) => {
                    if UnixStream::connect(&socket).await.is_ok() {
                        return Ok(None);
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                Err(TryLockError::Error(error)) => return Err(error.into()),
            }
        }
        bail!("could not activate the existing Pi Surface window")
    }
}

impl Drop for Instance {
    fn drop(&mut self) {
        // Keep the lock inode stable for launchers that have already opened it.
        let _ = fs::remove_file(&self.socket);
    }
}
