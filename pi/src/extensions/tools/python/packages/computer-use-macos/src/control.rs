use std::{
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use pyo3::{
    exceptions::{PyPermissionError, PyTimeoutError},
    prelude::*,
};

use crate::input::{Input, Point};

#[derive(PartialEq, Eq)]
enum Phase {
    Waiting,
    Ready,
    Denied,
    Revoked,
    Closed,
}

struct State {
    phase: Phase,
    input: Input,
    cleanup: Option<PyErr>,
    held_since: Option<Instant>,
    timer_running: bool,
}

impl State {
    fn check(&self) -> PyResult<()> {
        if self.phase != Phase::Ready {
            return Err(PyPermissionError::new_err("control is no longer active"));
        }
        self.input.check()
    }

    fn revoke(&mut self) {
        if self.phase == Phase::Ready {
            self.phase = Phase::Revoked;
            self.held_since = None;
            self.cleanup = self.input.release().err();
        }
    }

    // One sleeping timer per route, including across a sequence of short clicks.
    // Forgetting a key-up must not leave the desktop stuck between REPL calls.
    fn track_hold(&mut self, shared: &Shared) {
        const MAX_HOLD: Duration = Duration::from_secs(60);
        if !self.input.held() {
            self.held_since = None;
            return;
        }
        self.held_since.get_or_insert_with(Instant::now);
        if self.timer_running {
            return;
        }
        self.timer_running = true;
        let state = Arc::downgrade(shared);
        thread::spawn(move || {
            let mut delay = MAX_HOLD;
            loop {
                thread::sleep(delay);
                let Some(shared) = state.upgrade() else {
                    return;
                };
                let mut s = lock(&shared);
                let Some(start) = s.held_since else {
                    s.timer_running = false;
                    return;
                };
                delay = MAX_HOLD.saturating_sub(start.elapsed());
                if delay.is_zero() {
                    s.revoke();
                    return;
                }
            }
        });
    }
}

type Shared = Arc<Mutex<State>>;

fn lock(state: &Shared) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(|e| e.into_inner())
}

/// Each foreground scope owns a fresh panel and reader. No Python callbacks run
/// on the reader: it can release held inputs while the worker is busy in a cell.
#[pyclass]
pub struct Route {
    state: Shared,
    panel: Option<(Child, JoinHandle<()>)>,
}

#[pymethods]
impl Route {
    #[new]
    #[pyo3(signature = (pid, window, panel=None))]
    fn new(
        pid: i32,
        window: u32,
        panel: Option<(PathBuf, String, Option<String>)>,
    ) -> PyResult<Self> {
        let input = Input::new(pid, window, panel.is_some())?;
        let state = Arc::new(Mutex::new(State {
            input,
            phase: if panel.is_some() {
                Phase::Waiting
            } else {
                Phase::Ready
            },
            cleanup: None,
            held_since: None,
            timer_running: false,
        }));
        let panel = if let Some((path, name, return_to)) = panel {
            let mut child = Command::new(path)
                .arg(name)
                .args(return_to)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()?;
            let stdout = child.stdout.take().unwrap();
            let shared = state.clone();
            let reader = thread::spawn(move || {
                let mut lines = BufReader::new(stdout).lines();
                match lines.next().and_then(Result::ok).as_deref() {
                    Some("ready") => {
                        let mut s = lock(&shared);
                        if s.phase != Phase::Waiting {
                            return;
                        }
                        s.phase = Phase::Ready;
                    }
                    Some("denied") => {
                        lock(&shared).phase = Phase::Denied;
                        return;
                    }
                    _ => {
                        lock(&shared).phase = Phase::Revoked;
                        return;
                    }
                }
                // Any further frame, I/O failure or EOF ends the grant.
                let _ = lines.next();
                lock(&shared).revoke();
            });
            Some((child, reader))
        } else {
            None
        };
        Ok(Self { state, panel })
    }

    #[getter]
    fn panel_pid(&self) -> u32 {
        self.panel.as_ref().map_or(0, |(child, _)| child.id())
    }

    #[getter]
    fn revoked(&self) -> bool {
        lock(&self.state).phase == Phase::Revoked
    }

    fn wait(&self, py: Python<'_>, timeout: f64) -> PyResult<()> {
        let start = Instant::now();
        loop {
            match lock(&self.state).phase {
                Phase::Ready => return Ok(()),
                Phase::Waiting => {}
                Phase::Denied => {
                    return Err(PyPermissionError::new_err("foreground control denied"));
                }
                _ => {
                    return Err(PyPermissionError::new_err(
                        "foreground control disconnected",
                    ));
                }
            }
            if start.elapsed().as_secs_f64() >= timeout {
                return Err(PyTimeoutError::new_err("foreground confirmation timed out"));
            }
            py.detach(|| thread::sleep(Duration::from_millis(20)));
            py.check_signals()?;
        }
    }

    fn check(&self) -> PyResult<()> {
        lock(&self.state).check()
    }

    /// Counts actual Quartz posts, including releases and both halves of Unicode input.
    #[getter]
    fn posted(&self) -> u64 {
        lock(&self.state).input.posted.get()
    }

    fn key(&self, code: u16, press: bool) -> PyResult<()> {
        let mut s = lock(&self.state);
        s.check()?;
        s.input.key(code, press)?;
        s.track_hold(&self.state);
        Ok(())
    }

    fn text(&self, text: &str) -> PyResult<()> {
        let s = lock(&self.state);
        s.check()?;
        s.input.text(text)
    }

    fn mouse(
        &self,
        global: (f64, f64),
        local: (f64, f64),
        action: &str,
        button: u32,
        clicks: i64,
        delta: (i32, i32),
    ) -> PyResult<()> {
        let mut s = lock(&self.state);
        s.check()?;
        s.input
            .mouse(Point { global, local }, action, button, clicks, delta)?;
        s.track_hold(&self.state);
        Ok(())
    }

    fn release(&self) -> PyResult<()> {
        let mut s = lock(&self.state);
        s.held_since = None;
        s.input.release()
    }

    fn close(&mut self) -> PyResult<()> {
        let result = {
            let mut s = lock(&self.state);
            s.phase = Phase::Closed;
            s.held_since = None;
            s.input.release().and(s.cleanup.take().map_or(Ok(()), Err))
        };
        if let Some((mut child, reader)) = self.panel.take() {
            drop(child.stdin.take());
            let start = Instant::now();
            while child.try_wait()?.is_none() {
                if start.elapsed() > Duration::from_millis(250) {
                    let _ = child.kill();
                    child.wait()?;
                    break;
                }
                thread::sleep(Duration::from_millis(5));
            }
            let _ = reader.join();
        }
        result
    }
}

impl Drop for Route {
    fn drop(&mut self) {
        let _ = self.close();
    }
}
