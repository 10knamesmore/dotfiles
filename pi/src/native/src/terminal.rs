mod ghostty;
mod log;
mod pty;

use ghostty::{Renderer, Screen, Scroll};
use log::Log;
use napi::bindgen_prelude::{FnArgs, Function};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Error, Result, Status};
use napi_derive::napi;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Pid, Signal, kill_process_group};
use rustix::termios::tcsetwinsize;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, Command, ExitStatus};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::Duration;

struct Process {
    child: Child,
    master: Arc<File>,
}

impl Process {
    fn stop(&mut self) {
        if kill_process_group(Pid::from_child(&self.child), Signal::KILL).is_err() {
            let _ = self.child.kill();
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // A failed reader or thread launch must not leave the shell behind.
        if let Ok(None) = self.child.try_wait() {
            self.stop();
            let _ = self.child.wait();
        }
    }
}

struct State {
    process: Option<Process>,
    screen: Screen,
    size: (u16, u16),
    listener: Option<OutputListener>,
}

struct OutputListener {
    notify: ThreadsafeFunction<(), (), (), Status, false, true>,
    pending: bool,
}

#[napi(object)]
pub struct TerminalCommand {
    pub shell: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
    pub stdin: Option<String>,
    pub log_path: String,
    pub cols: u16,
    pub rows: u16,
}

#[napi(object)]
pub struct TerminalUpdate {
    /// Zero-based viewport row and replacement SGR text for each changed line.
    pub changes: Vec<(u16, String)>,
    pub following: bool,
}

type ExitArgs = FnArgs<(Option<i32>, Option<i32>, Option<String>)>;

/// A read-only terminal. The final screen and scrollback remain accessible
/// after the exit callback, until the owning Pi session disposes the handle.
#[napi]
pub struct NativeTerminal {
    pid: u32,
    state: Option<Arc<Mutex<State>>>,
}

#[napi]
impl NativeTerminal {
    #[napi(constructor)]
    pub fn new(
        command: TerminalCommand,
        #[napi(
            ts_arg_type = "(code: number | null, signal: number | null, error: string | null) => void"
        )]
        on_exit: Function<'_, ExitArgs, ()>,
    ) -> Result<Self> {
        let TerminalCommand {
            shell,
            args,
            cwd,
            env,
            stdin,
            log_path,
            cols,
            rows,
        } = command;
        let exit = on_exit.build_threadsafe_function::<ExitArgs>().build()?;
        let screen = Screen::new(cols, rows).map_err(Error::from_reason)?;
        let log = File::options()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(log_path)?;
        let (child, master) = pty::spawn(
            Command::new(shell)
                .args(args)
                .current_dir(cwd)
                .env_clear()
                .envs(env),
            stdin,
            cols,
            rows,
        )?;
        let pid = child.id();
        let master = Arc::new(master);
        let state = Arc::new(Mutex::new(State {
            process: Some(Process {
                child,
                master: master.clone(),
            }),
            screen,
            size: (cols, rows),
            listener: None,
        }));
        let reader = state.clone();
        thread::Builder::new()
            .name(format!("bash-{pid}"))
            .spawn(move || {
                let result = read_output(&reader, master, Log::new(log));
                let args = match result {
                    Ok(status) => (status.code(), status.signal(), None),
                    Err(error) => {
                        drop(reader.lock().unwrap().process.take());
                        (None, None, Some(error.to_string()))
                    }
                };
                exit.call(args.into(), ThreadsafeFunctionCallMode::NonBlocking);
            })?;
        Ok(Self {
            pid,
            state: Some(state),
        })
    }

    #[napi(getter)]
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Only one view can consume the terminal's scroll position and dirty rows.
    #[napi]
    pub fn attach(&self, on_output: Function<'_, (), ()>) -> Result<NativeTerminalView> {
        let terminal = self
            .state
            .as_ref()
            .ok_or_else(|| Error::from_reason("Terminal closed"))?;
        let renderer = Renderer::new().map_err(Error::from_reason)?;
        let notify = on_output
            .build_threadsafe_function::<()>()
            .weak::<true>()
            .build()?;
        let mut state = terminal.lock().unwrap();
        if state.listener.is_some() {
            return Err(Error::from_reason("Terminal already has a view"));
        }
        state
            .screen
            .scroll(Scroll::Bottom)
            .map_err(Error::from_reason)?;
        state.listener = Some(OutputListener {
            notify,
            pending: false,
        });
        Ok(NativeTerminalView {
            inner: Some(Attachment {
                terminal: Arc::downgrade(terminal),
                renderer,
            }),
        })
    }

    #[napi]
    pub fn stop(&self) {
        if let Some(state) = &self.state
            && let Some(process) = &mut state.lock().unwrap().process
        {
            process.stop();
        }
    }

    #[napi]
    pub fn dispose(&mut self) {
        self.stop();
        if let Some(state) = self.state.take() {
            state.lock().unwrap().listener = None;
        }
    }
}

impl Drop for NativeTerminal {
    fn drop(&mut self) {
        self.dispose();
    }
}

struct Attachment {
    terminal: Weak<Mutex<State>>,
    renderer: Renderer,
}

impl Drop for Attachment {
    fn drop(&mut self) {
        if let Some(state) = self.terminal.upgrade() {
            state.lock().unwrap().listener = None;
        }
    }
}

#[napi]
pub struct NativeTerminalView {
    inner: Option<Attachment>,
}

impl NativeTerminalView {
    fn attached(&mut self) -> Result<(Arc<Mutex<State>>, &mut Renderer)> {
        let closed = || Error::from_reason("Terminal view closed");
        let view = self.inner.as_mut().ok_or_else(closed)?;
        Ok((
            view.terminal.upgrade().ok_or_else(closed)?,
            &mut view.renderer,
        ))
    }

    fn scroll(&mut self, scroll: Scroll) -> Result<()> {
        let (terminal, _) = self.attached()?;
        terminal
            .lock()
            .unwrap()
            .screen
            .scroll(scroll)
            .map_err(Error::from_reason)
    }
}

#[napi]
impl NativeTerminalView {
    #[napi]
    pub fn scroll_by(&mut self, lines: i32) -> Result<()> {
        self.scroll(Scroll::By(lines))
    }

    #[napi]
    pub fn scroll_to_top(&mut self) -> Result<()> {
        self.scroll(Scroll::Top)
    }

    #[napi]
    pub fn scroll_to_bottom(&mut self) -> Result<()> {
        self.scroll(Scroll::Bottom)
    }

    #[napi]
    pub fn read_changes(&mut self, cols: u16, rows: u16) -> Result<TerminalUpdate> {
        let (terminal, renderer) = self.attached()?;
        let following = {
            let mut state = terminal.lock().unwrap();
            if state.size != (cols, rows) {
                if let Some(process) = &state.process {
                    tcsetwinsize(&*process.master, pty::size(cols, rows))
                        .map_err(io::Error::from)?;
                }
                state
                    .screen
                    .resize(cols, rows)
                    .map_err(Error::from_reason)?;
                state.size = (cols, rows);
            }
            let following = renderer
                .capture(&mut state.screen)
                .map_err(Error::from_reason)?;
            if let Some(listener) = &mut state.listener {
                listener.pending = false;
            }
            following
        };
        renderer.read_changes(following).map_err(Error::from_reason)
    }

    #[napi]
    pub fn dispose(&mut self) {
        self.inner = None;
    }
}

fn read_output(state: &Mutex<State>, master: Arc<File>, mut log: Log) -> io::Result<ExitStatus> {
    let mut buf = [0; 32 * 1024];
    let mut eof = false;
    let timeout = Duration::from_millis(100);
    loop {
        // Serialize waitpid and stop so a reaped PID is never signalled.
        let status = {
            let mut state = state.lock().unwrap();
            let status = state.process.as_mut().unwrap().child.try_wait()?;
            if status.is_some() {
                state.process = None;
            }
            status
        };
        if status.is_none() {
            if eof {
                thread::sleep(timeout);
                continue;
            }
            let mut fds = [PollFd::new(&*master, PollFlags::IN)];
            match poll(&mut fds, Some(&Timespec::try_from(timeout).unwrap())) {
                Ok(0) | Err(rustix::io::Errno::INTR) => continue,
                Err(error) => return Err(error.into()),
                Ok(_) => {}
            }
        }
        // Drain buffered output after the shell exits, without waiting for EOF
        // from descendants that inherited the terminal and continue writing.
        for _ in 0..32 {
            let size = match (&*master).read(&mut buf) {
                Ok(0) => {
                    eof = true;
                    break;
                }
                Ok(size) => size,
                Err(e) if e.raw_os_error() == Some(libc::EIO) => {
                    eof = true;
                    break;
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            let bytes = &buf[..size];
            {
                let mut state = state.lock().unwrap();
                state.screen.feed(bytes);
                if let Some(listener) = &mut state.listener
                    && !listener.pending
                {
                    listener.pending = listener
                        .notify
                        .call((), ThreadsafeFunctionCallMode::NonBlocking)
                        == Status::Ok;
                }
            }
            log.append(bytes)?;
        }
        if let Some(status) = status {
            return Ok(status);
        }
    }
}
