use std::mem::MaybeUninit;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::{MainThreadMarker, rc::autoreleasepool};
use objc2_app_kit::{
    NSApplicationActivationOptions, NSRunningApplication, NSWorkspace, NSWorkspaceOpenConfiguration,
};
use objc2_core_foundation::{CFRunLoop, kCFRunLoopDefaultMode};
use objc2_foundation::{NSError, NSString, NSURL};
use pyo3::exceptions::{PyFileNotFoundError, PyProcessLookupError, PyRuntimeError, PyTimeoutError};
use pyo3::prelude::*;
use pyo3::types::PyDict;

use crate::ax::{ax_app, ax_window};

#[pyfunction(name = "birth")]
pub fn started(pid: i32) -> Option<u64> {
    let mut info = MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = size_of::<libc::proc_bsdinfo>() as i32;
    let written = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if written != size {
        return None;
    }
    let info = unsafe { info.assume_init() };
    Some(info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)
}

// NSWorkspace caches the running applications until the main run loop advances.
// The Python worker has no NSApplication event loop.
fn refresh() -> PyResult<()> {
    MainThreadMarker::new()
        .ok_or_else(|| PyRuntimeError::new_err("NSWorkspace queries require the main thread"))?;
    CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, 0.001, false);
    Ok(())
}

fn active_pid(ws: &NSWorkspace) -> Option<i32> {
    ws.frontmostApplication()
        .map(|app| app.processIdentifier())
        .filter(|pid| *pid > 0)
}

/// List running apps with a readable kernel start time (Unix microseconds).
#[pyfunction]
pub fn apps(py: Python<'_>) -> PyResult<Vec<Bound<'_, PyDict>>> {
    autoreleasepool(|_| {
        let ws = NSWorkspace::sharedWorkspace();
        refresh()?;
        let front = active_pid(&ws);
        let mut result = Vec::new();
        for app in ws.runningApplications().to_vec() {
            let pid = app.processIdentifier();
            if pid <= 0 || app.isTerminated() {
                continue;
            }
            let Some(start) = started(pid) else { continue };
            let entry = PyDict::new(py);
            entry.set_item("pid", pid)?;
            entry.set_item(
                "name",
                app.localizedName()
                    .map(|s| s.to_string())
                    .unwrap_or_default(),
            )?;
            entry.set_item("bundle_id", app.bundleIdentifier().map(|s| s.to_string()))?;
            entry.set_item(
                "bundle_path",
                app.bundleURL()
                    .and_then(|url| url.path())
                    .map(|p| p.to_string()),
            )?;
            entry.set_item("frontmost", front == Some(pid))?;
            entry.set_item("started", start)?;
            result.push(entry);
        }
        Ok(result)
    })
}

#[pyfunction]
pub fn frontmost() -> PyResult<i32> {
    autoreleasepool(|_| {
        let ws = NSWorkspace::sharedWorkspace();
        refresh()?;
        active_pid(&ws).ok_or_else(|| PyRuntimeError::new_err("no frontmost application"))
    })
}

/// Request a background launch or reuse. The app can still activate itself.
#[pyfunction]
pub fn launch(py: Python<'_>, path_or_bundle: &str) -> PyResult<i32> {
    let (tx, rx) = mpsc::channel();
    autoreleasepool(|_| -> PyResult<()> {
        let ws = NSWorkspace::sharedWorkspace();
        let input = NSString::from_str(path_or_bundle);
        let url = if path_or_bundle.contains('/') {
            NSURL::fileURLWithPath(&input.stringByExpandingTildeInPath())
        } else if let Some(url) = ws.URLForApplicationWithBundleIdentifier(&input) {
            url
        } else if path_or_bundle.ends_with(".app") {
            NSURL::fileURLWithPath(&input)
        } else {
            return Err(PyFileNotFoundError::new_err(path_or_bundle.to_owned()));
        };
        let config = NSWorkspaceOpenConfiguration::configuration();
        config.setActivates(false);
        config.setAddsToRecentItems(false);
        config.setPromptsUserIfNeeded(false);
        // The callback runs on a concurrent queue, possibly after timeout.
        let callback = RcBlock::new(move |app: *mut NSRunningApplication, err: *mut NSError| {
            let result = if let Some(err) = unsafe { err.as_ref() } {
                Err(err.localizedDescription().to_string())
            } else {
                unsafe { app.as_ref() }
                    .map(|app| app.processIdentifier())
                    .filter(|pid| *pid > 0)
                    .ok_or_else(|| "NSWorkspace returned no application PID".to_owned())
            };
            let _ = tx.send(result);
        });
        ws.openApplicationAtURL_configuration_completionHandler(&url, &config, Some(&callback));
        Ok(())
    })?;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        py.check_signals()?;
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(result) => return result.map_err(PyRuntimeError::new_err),
            Err(RecvTimeoutError::Timeout) if Instant::now() < deadline => continue,
            Err(RecvTimeoutError::Timeout) => {
                return Err(PyTimeoutError::new_err(
                    "launch timed out; the app may still start",
                ));
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err(PyRuntimeError::new_err(
                    "NSWorkspace dropped the launch callback",
                ));
            }
        }
    }
}

/// Activate and raise one window. Failure can leave the app active.
#[pyfunction]
pub fn activate(
    py: Python<'_>,
    pid: i32,
    window_id: u32,
    check: &Bound<'_, PyAny>,
) -> PyResult<()> {
    autoreleasepool(|_| {
        refresh()?;
        let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .ok_or_else(|| PyProcessLookupError::new_err(pid))?;
        let window = ax_window(pid, window_id)?;
        let application = ax_app(pid)?;
        crate::windows::check_owner(pid, window_id)?;
        py.check_signals()?;
        check.call0()?;
        if frontmost()? != pid && !app.activateWithOptions(NSApplicationActivationOptions::empty())
        {
            return Err(PyRuntimeError::new_err(format!(
                "activation refused for PID {pid}"
            )));
        }
        check.call0()?;
        window.raise(check)?;
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            py.check_signals()?;
            check.call0()?;
            if frontmost()? == pid
                && let Some(focused) = application.focused_window()?
                && focused.same(&window)
            {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(PyTimeoutError::new_err(format!(
                    "could not confirm focus on window {window_id} of PID {pid}"
                )));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    })
}
