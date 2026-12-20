use rustix::fs::{OFlags, fcntl_setfl};
use rustix::io::{FdFlags, fcntl_setfd};
use rustix::process::{ioctl_tiocsctty, setsid};
use rustix::termios::{Winsize, tcsetwinsize};
use std::fs::File;
use std::io::{self, Seek, Write};
use std::os::fd::FromRawFd;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};

pub(super) fn size(cols: u16, rows: u16) -> Winsize {
    Winsize {
        ws_col: cols,
        ws_row: rows,
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

pub(super) fn spawn(
    command: &mut Command,
    stdin: Option<String>,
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
    tcsetwinsize(&slave, size(cols, rows))?;
    fcntl_setfl(&master, OFlags::NONBLOCK)?;

    // Keep stdin noninteractive, including shells that read their script from fd 0.
    let input = match stdin {
        Some(script) => {
            let mut file = tempfile::tempfile()?;
            file.write_all(script.as_bytes())?;
            file.rewind()?;
            Stdio::from(file)
        }
        None => Stdio::null(),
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
