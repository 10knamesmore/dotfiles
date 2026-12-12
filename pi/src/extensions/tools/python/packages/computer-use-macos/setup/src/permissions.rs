use std::fs;
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Deserialize;

#[derive(Deserialize)]
pub struct Permissions {
    pub ax: bool,
    pub post: bool,
    pub screen: bool,
    pub app: String,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Permission {
    Control,
    Screen,
}

impl Permission {
    pub fn granted(self, status: &Permissions) -> bool {
        match self {
            Self::Control => status.ax && status.post,
            Self::Screen => status.screen,
        }
    }
}

#[derive(Clone, Copy)]
pub enum Operation {
    Check,
    Request(Permission),
}

impl Operation {
    fn execute(self, resources: PathBuf, cancel: Receiver<()>) -> Result<Permissions, String> {
        let tools = fs::read_to_string(resources.join("python-tools"))
            .map(PathBuf::from)
            .map_err(|_| "无法读取工具路径，请重新安装 PiPython Setup。")?;
        let python = tools.join(".venv/bin/python");
        let script = tools.join("macos/permissions.py");
        if !tools.is_absolute() || !python.is_file() || !script.is_file() {
            return Err("找不到 Python 环境或权限脚本，请运行 dots sync 后重试。".into());
        }
        let invoke = |args: [&str; 2], seconds| {
            let mut command = Command::new(&python);
            command.current_dir(&tools).arg(&script).args(args);
            run(command, Duration::from_secs(seconds), &cancel)
                .map_err(|e| format!("权限脚本运行失败：{e}"))
        };
        if let Self::Request(permission) = self {
            let target = match permission {
                Permission::Control => "control",
                Permission::Screen => "screen",
            };
            invoke(["--request", target], 180)?;
        }
        // 系统授权后要用新的 PiPython 实例预检，期间仍由同一任务持有请求。
        let output = invoke(["--check", "--json"], 60)?;
        let status: Permissions = serde_json::from_str(&output)
            .map_err(|_| "无法读取权限状态，请更新 PiPython 后重试。")?;
        if !Path::new(&status.app).is_absolute() {
            return Err("权限脚本未返回 PiPython.app 的完整路径。".into());
        }
        Ok(status)
    }
}

fn run(mut command: Command, timeout: Duration, cancel: &Receiver<()>) -> io::Result<String> {
    // 匿名文件让脚本可以写出完整诊断，避免等待退出时被写满的管道阻塞。
    let mut stdout = tempfile::tempfile()?;
    let mut stderr = tempfile::tempfile()?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?)
        .spawn()?;
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            let file = if status.success() {
                &mut stdout
            } else {
                &mut stderr
            };
            file.rewind()?;
            let mut text = String::new();
            file.read_to_string(&mut text)?;
            if status.success() {
                return Ok(text);
            }
            let detail = text.trim().lines().next_back().unwrap_or("");
            return Err(io::Error::other(format!("{detail} ({status})")));
        }
        let cancelled = !matches!(
            cancel.recv_timeout(Duration::from_millis(80)),
            Err(RecvTimeoutError::Timeout)
        );
        if cancelled || Instant::now() >= deadline {
            // SAFETY: 子进程尚未被回收，PID 仍归它所有。先让 Python 在 finally 中清理诊断实例。
            unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGINT) };
            for _ in 0..10 {
                if child.try_wait()?.is_some() {
                    break;
                }
                thread::sleep(Duration::from_millis(40));
            }
            if child.try_wait()?.is_none() {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Err(io::Error::new(io::ErrorKind::TimedOut, "等待超时，请重试"));
        }
    }
}

pub struct Job {
    pub operation: Operation,
    cancel: Sender<()>,
    worker: JoinHandle<Result<Permissions, String>>,
}

impl Job {
    pub fn start(op: Operation, resources: PathBuf) -> Result<Self, String> {
        let (cancel, stop) = mpsc::channel();
        let worker = thread::Builder::new()
            .spawn(move || op.execute(resources, stop))
            .map_err(|e| format!("无法启动权限检查：{e}"))?;
        Ok(Self {
            operation: op,
            cancel,
            worker,
        })
    }

    pub fn finished(&self) -> bool {
        self.worker.is_finished()
    }

    pub fn finish(self) -> Result<Permissions, String> {
        self.worker
            .join()
            .map_err(|_| "权限检查意外中断，请重试。")?
    }

    pub fn cancel(self) {
        let _ = self.cancel.send(());
        let _ = self.worker.join();
    }
}
