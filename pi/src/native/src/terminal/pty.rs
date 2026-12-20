use rustix::fs::{OFlags, fcntl_setfl};
use rustix::io::{FdFlags, fcntl_setfd};
use rustix::process::{ioctl_tiocsctty, setsid};
use rustix::termios::{Winsize, tcsetwinsize};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Seek, Write};
use std::os::fd::FromRawFd;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};

pub(super) const CELL_WIDTH: u16 = 8;
pub(super) const CELL_HEIGHT: u16 = 16;

pub(super) fn size(cols: u16, rows: u16, interactive: bool) -> Winsize {
    Winsize {
        ws_col: cols,
        ws_row: rows,
        ws_xpixel: if interactive {
            cols.saturating_mul(CELL_WIDTH)
        } else {
            0
        },
        ws_ypixel: if interactive {
            rows.saturating_mul(CELL_HEIGHT)
        } else {
            0
        },
    }
}

pub(super) enum Input {
    Interactive,
    Script(String),
    Closed,
}

pub(super) fn spawn(
    command: &mut Command,
    stdin: Input,
    cols: u16,
    rows: u16,
) -> io::Result<(Child, File)> {
    let (mut master, mut slave) = (-1, -1);
    // openpty initializes both descriptors on success.
    let (master, slave) = unsafe {
        if libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) != 0
        {
            return Err(io::Error::last_os_error());
        }
        (File::from_raw_fd(master), File::from_raw_fd(slave))
    };
    fcntl_setfd(&master, FdFlags::CLOEXEC)?;
    fcntl_setfd(&slave, FdFlags::CLOEXEC)?;
    tcsetwinsize(
        &slave,
        size(cols, rows, matches!(stdin, Input::Interactive)),
    )?;
    fcntl_setfl(&master, OFlags::NONBLOCK)?;

    let input = match stdin {
        Input::Interactive => Stdio::from(slave.try_clone()?),
        Input::Script(script) => {
            let mut file = tempfile::tempfile()?;
            file.write_all(script.as_bytes())?;
            file.rewind()?;
            Stdio::from(file)
        }
        Input::Closed => Stdio::null(),
    };
    command
        .stdin(input)
        .stdout(slave.try_clone()?)
        .stderr(slave);
    // After fork, use only async-signal-safe operations. Command has already
    // installed the slave on fd 1. The controlling tty delivers SIGWINCH.
    unsafe {
        command.pre_exec(|| {
            setsid()?;
            ioctl_tiocsctty(std::os::fd::BorrowedFd::borrow_raw(libc::STDOUT_FILENO))?;
            Ok(())
        });
    }
    Ok((command.spawn()?, master))
}

/// Never wait for a full PTY under the screen lock. The reader resumes
/// partial writes on POLLOUT while it continues to drain the other direction.
pub(super) fn flush(mut master: &File, pending: &mut VecDeque<u8>) -> io::Result<()> {
    while !pending.is_empty() {
        match master.write(pending.as_slices().0) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => {
                pending.drain(..n);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}
