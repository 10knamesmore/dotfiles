mod ghostty;
mod log;
mod pty;

use ghostty::{Input, Region, Renderer, Screen, Scroll, Snapshot};
use log::Log;
use napi::bindgen_prelude::{FnArgs, Function};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Error, Result, Status};
use napi_derive::napi;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Pid, Signal, kill_process, kill_process_group};
use rustix::termios::{tcgetpgrp, tcsetwinsize};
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
    observer: Option<OutputListener>,
}

struct OutputListener {
    notify: ThreadsafeFunction<(), (), (), Status, false, true>,
    pending: bool,
}

impl OutputListener {
    fn new(callback: Function<'_, (), ()>) -> Result<Self> {
        Ok(Self {
            notify: callback
                .build_threadsafe_function::<()>()
                .weak::<true>()
                .build()?,
            pending: false,
        })
    }

    fn invalidate(&mut self) {
        if !self.pending {
            self.pending = self
                .notify
                .call((), ThreadsafeFunctionCallMode::NonBlocking)
                == Status::Ok;
        }
    }
}

impl State {
    fn invalidate(&mut self) {
        if let Some(listener) = &mut self.listener {
            listener.invalidate();
        }
        if let Some(observer) = &mut self.observer {
            observer.invalidate();
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) -> Result<()> {
        if self.size == (cols, rows) {
            return Ok(());
        }
        if let Some(process) = &self.process {
            tcsetwinsize(
                &*process.master,
                pty::size(cols, rows, self.observer.is_some()),
            )
            .map_err(io::Error::from)?;
        }
        self.screen.resize(cols, rows).map_err(Error::from_reason)?;
        self.size = (cols, rows);
        self.flush_input()?;
        Ok(())
    }

    fn flush_input(&self) -> io::Result<bool> {
        if let (Some(process), Some(mut input)) = (&self.process, self.screen.input()) {
            pty::flush(&process.master, &mut input)?;
            return Ok(!input.is_empty());
        }
        Ok(false)
    }
}

#[napi(object)]
pub struct TerminalCommand {
    pub shell: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
    pub stdin: Option<String>,
    pub log_path: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

/// Zero-based terminal cell coordinates.
#[napi(object, object_from_js = false)]
pub struct TerminalCursor {
    pub row: u32,
    pub col: u16,
}

#[napi(object, object_from_js = false)]
pub struct TerminalBuffer {
    /// Physical SGR rows of the current screen, starting with its scrollback.
    /// Unstyled trailing spaces are trimmed; empty rows remain in place.
    pub lines: Vec<String>,
    /// Position in `lines`, even when the terminal hides the cursor.
    pub cursor: TerminalCursor,
}

#[napi(object, object_from_js = false)]
pub struct TerminalUpdate {
    /// Zero-based viewport row and replacement SGR text for each changed line.
    pub changes: Vec<(u16, String)>,
    pub following: bool,
    /// Current viewport position, omitted when hidden or browsing scrollback.
    pub cursor: Option<TerminalCursor>,
}

type ExitArgs = FnArgs<(Option<i32>, Option<i32>, Option<String>)>;

/// The final screen and scrollback remain available after exit until disposal.
#[napi]
pub struct NativeTerminal {
    pid: u32,
    state: Option<Arc<Mutex<State>>>,
}

#[napi]
impl NativeTerminal {
    /// A background job supplies `logPath` and optionally a script on stdin.
    /// An interactive job supplies `onChange` and uses the PTY for all three streams.
    #[napi(constructor)]
    pub fn new(
        command: TerminalCommand,
        #[napi(
            ts_arg_type = "(code: number | null, signal: number | null, error: string | null) => void"
        )]
        on_exit: Function<'_, ExitArgs, ()>,
        on_change: Option<Function<'_, (), ()>>,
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
        let observer = on_change.map(OutputListener::new).transpose()?;
        let (stdin, log) = match (log_path, observer.is_some(), stdin) {
            (Some(path), false, script) => {
                let file = File::options()
                    .create_new(true)
                    .write(true)
                    .mode(0o600)
                    .open(path)?;
                (
                    script.map_or(pty::Input::Closed, pty::Input::Script),
                    Some(Log::new(file)),
                )
            }
            (None, true, None) => (pty::Input::Interactive, None),
            _ => {
                return Err(Error::from_reason(
                    "Expected a background log or an interactive terminal callback",
                ));
            }
        };
        let screen = Screen::new(cols, rows, observer.is_some()).map_err(Error::from_reason)?;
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
            observer,
        }));
        let reader = state.clone();
        thread::Builder::new()
            .name(format!("pty-{pid}"))
            .spawn(move || {
                let result = read_output(&reader, master, log);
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

    fn state(&self) -> Result<std::sync::MutexGuard<'_, State>> {
        Ok(self
            .state
            .as_ref()
            .ok_or_else(|| Error::from_reason("Terminal closed"))?
            .lock()
            .unwrap())
    }

    /// Read the active grid independently of a preview's viewport and dirty rows.
    #[napi]
    pub fn snapshot(&self, trim: bool, cells: bool, region: Option<Region>) -> Result<Snapshot> {
        let mut state = self.state()?;
        if let Some(observer) = &mut state.observer {
            observer.pending = false;
        }
        state
            .screen
            .snapshot(region, trim, cells)
            .map_err(Error::from_reason)
    }

    #[napi]
    pub fn history(&self, ansi: bool) -> Result<String> {
        self.state()?
            .screen
            .history(ansi)
            .map_err(Error::from_reason)
    }

    /// Capture the current screen and scrollback without moving the view or consuming changes.
    /// This synchronously scans the full grid. Use `readChanges` for live rendering.
    #[napi]
    pub fn buffer(&self) -> Result<TerminalBuffer> {
        self.state()?.screen.buffer().map_err(Error::from_reason)
    }

    #[napi]
    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        let mut state = self.state()?;
        state.resize(cols, rows)?;
        state.invalidate();
        Ok(())
    }

    /// Each result reports whether the event queued bytes for the PTY.
    #[napi]
    pub fn input(&self, events: Vec<Input>) -> Result<Vec<bool>> {
        let state = self.state()?;
        let process = state
            .process
            .as_ref()
            .ok_or_else(|| Error::from_reason("Terminal process exited"))?;
        let encoded = events
            .into_iter()
            .map(|event| state.screen.encode(event, state.size))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Error::from_reason)?;
        let mut input = state
            .screen
            .input()
            .ok_or_else(|| Error::from_reason("Read-only terminal"))?;
        let mut sent = Vec::with_capacity(encoded.len());
        for bytes in encoded {
            sent.push(!bytes.is_empty());
            input.extend(bytes);
        }
        pty::flush(&process.master, &mut input)?;
        Ok(sent)
    }

    #[napi]
    pub fn signal(&self, number: i32, target: String) -> Result<()> {
        let signal =
            Signal::from_named_raw(number).ok_or_else(|| Error::from_reason("Unknown signal"))?;
        let state = self.state()?;
        let process = state
            .process
            .as_ref()
            .ok_or_else(|| Error::from_reason("Terminal process exited"))?;
        let pid = Pid::from_child(&process.child);
        match target.as_str() {
            "process" => kill_process(pid, signal),
            "process_group" => kill_process_group(pid, signal),
            "foreground" => {
                tcgetpgrp(&*process.master).and_then(|group| kill_process_group(group, signal))
            }
            _ => return Err(Error::from_reason("Unknown signal target")),
        }
        .map_err(io::Error::from)?;
        Ok(())
    }

    /// Only one view can consume the terminal's scroll position and dirty rows.
    #[napi]
    pub fn attach(&self, on_output: Function<'_, (), ()>) -> Result<NativeTerminalView> {
        let terminal = self
            .state
            .as_ref()
            .ok_or_else(|| Error::from_reason("Terminal closed"))?;
        let renderer = Renderer::new().map_err(Error::from_reason)?;
        let listener = OutputListener::new(on_output)?;
        let mut state = terminal.lock().unwrap();
        if state.listener.is_some() {
            return Err(Error::from_reason("Terminal already has a view"));
        }
        state
            .screen
            .scroll(Scroll::Bottom)
            .map_err(Error::from_reason)?;
        state.listener = Some(listener);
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
            let mut state = state.lock().unwrap();
            state.listener = None;
            state.observer = None;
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
            state.resize(cols, rows)?;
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

fn read_output(
    state: &Mutex<State>,
    master: Arc<File>,
    mut log: Option<Log>,
) -> io::Result<ExitStatus> {
    let mut buf = [0; 32 * 1024];
    let mut eof = false;
    let timeout = Duration::from_millis(100);
    loop {
        // Serialize waitpid and stop so a reaped PID is never signalled.
        let mut interest = PollFlags::IN;
        let status = {
            let mut state = state.lock().unwrap();
            let status = state.process.as_mut().unwrap().child.try_wait()?;
            if status.is_some() {
                state.process = None;
            } else if !eof && state.flush_input()? {
                interest |= PollFlags::OUT;
            }
            status
        };
        if status.is_none() {
            if eof {
                thread::sleep(timeout);
                continue;
            }
            let mut fds = [PollFd::new(&*master, interest)];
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
                state.invalidate();
            }
            if let Some(log) = &mut log {
                log.append(bytes)?;
            }
        }
        if let Some(status) = status {
            return Ok(status);
        }
    }
}
