use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::AnyThread;
use objc2::rc::{Retained, autoreleasepool};
use objc2_core_foundation::{CFMutableData, CFString};
use objc2_core_graphics::{CGImage, CGPreflightScreenCaptureAccess};
use objc2_foundation::{NSArray, NSError};
use objc2_image_io::CGImageDestination;
use objc2_screen_capture_kit::{
    SCContentFilter, SCScreenshotManager, SCShareableContent, SCStreamConfiguration,
};
use pyo3::exceptions::{PyPermissionError, PyRuntimeError, PyTimeoutError, PyValueError};
use pyo3::prelude::*;

enum Target {
    Window { id: u32, owner: i32 },
    Display { id: u32, include: i32, exclude: i32 },
}

impl Target {
    fn filter(&self, content: &SCShareableContent) -> PyResult<Retained<SCContentFilter>> {
        // Keep all selections within this snapshot. A missing target must never
        // turn a filtered capture into an unfiltered desktop screenshot.
        unsafe {
            match *self {
                Self::Window { id, owner } => {
                    let window = content
                        .windows()
                        .iter()
                        .find(|w| w.windowID() == id)
                        .ok_or_else(|| {
                            PyRuntimeError::new_err(format!(
                                "Window {id} is not available to ScreenCaptureKit"
                            ))
                        })?;
                    if window.owningApplication().map(|app| app.processID()) != Some(owner) {
                        return Err(PyRuntimeError::new_err(format!(
                            "Window {id} no longer belongs to PID {owner}"
                        )));
                    }
                    if !window.isOnScreen() {
                        return Err(PyRuntimeError::new_err(format!(
                            "Window {id} is off screen"
                        )));
                    }
                    Ok(SCContentFilter::initWithDesktopIndependentWindow(
                        SCContentFilter::alloc(),
                        &window,
                    ))
                }
                Self::Display {
                    id,
                    include,
                    exclude,
                } => {
                    let display = content
                        .displays()
                        .iter()
                        .find(|d| d.displayID() == id)
                        .ok_or_else(|| {
                            PyRuntimeError::new_err(format!(
                                "Display {id} is not available to ScreenCaptureKit"
                            ))
                        })?;
                    let windows = NSArray::new();
                    if include == 0 && exclude == 0 {
                        return Ok(SCContentFilter::initWithDisplay_excludingWindows(
                            SCContentFilter::alloc(),
                            &display,
                            &windows,
                        ));
                    }
                    if include != 0 {
                        // A helper process may share its parent's bundle identity.
                        // Select the actual PID's windows rather than the bundle.
                        let owned: Vec<_> = content
                            .windows()
                            .iter()
                            .filter(|w| {
                                w.isOnScreen()
                                    && w.owningApplication()
                                        .is_some_and(|a| a.processID() == include)
                            })
                            .collect();
                        if owned.is_empty() {
                            return Err(PyRuntimeError::new_err(format!(
                                "no windows available for PID {include}"
                            )));
                        }
                        return Ok(SCContentFilter::initWithDisplay_includingWindows(
                            SCContentFilter::alloc(),
                            &display,
                            &NSArray::from_retained_slice(&owned),
                        ));
                    }
                    let app = content
                        .applications()
                        .iter()
                        .find(|app| app.processID() == exclude)
                        .ok_or_else(|| {
                            PyRuntimeError::new_err(format!(
                                "ScreenCaptureKit cannot filter PID {exclude} on display {id}"
                            ))
                        })?;
                    let apps = NSArray::from_slice(&[&*app]);
                    Ok(
                        SCContentFilter::initWithDisplay_excludingApplications_exceptingWindows(
                            SCContentFilter::alloc(),
                            &display,
                            &apps,
                            &windows,
                        ),
                    )
                }
            }
        }
    }
}

// The completion queue hands off one retained, read-only snapshot. All object
// traversal and filter construction happen on the caller's thread.
struct Snapshot(Retained<SCShareableContent>);
unsafe impl Send for Snapshot {}

fn wait<T: Send>(
    py: Python<'_>,
    mut receiver: Receiver<Result<T, String>>,
    deadline: Instant,
    operation: &'static str,
) -> PyResult<T> {
    loop {
        py.check_signals()?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(PyTimeoutError::new_err(format!("{operation} timed out")));
        }
        let slice = remaining.min(Duration::from_millis(50));
        let receiver = &mut receiver;
        match py.detach(move || receiver.recv_timeout(slice)) {
            Ok(Ok(value)) => return Ok(value),
            Ok(Err(error)) => return Err(PyRuntimeError::new_err(format!("{operation}: {error}"))),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                return Err(PyRuntimeError::new_err(format!(
                    "{operation} ended without a result"
                )));
            }
        }
    }
}

fn failure(error: &NSError) -> String {
    format!(
        "{} ({} {})",
        error.localizedDescription(),
        error.domain(),
        error.code()
    )
}

fn snapshot(py: Python<'_>, deadline: Instant) -> PyResult<Snapshot> {
    let (tx, rx) = channel();
    let callback = RcBlock::new(
        move |content: *mut SCShareableContent, error: *mut NSError| {
            // Both pointers are borrowed for the duration of this callback.
            let result = autoreleasepool(|_| unsafe {
                if let Some(error) = error.as_ref() {
                    Err(failure(error))
                } else {
                    Retained::retain(content)
                        .map(Snapshot)
                        .ok_or_else(|| "No shareable content".to_owned())
                }
            });
            let _ = tx.send(result);
        },
    );
    unsafe { SCShareableContent::getShareableContentWithCompletionHandler(&callback) };
    drop(callback);
    wait(py, rx, deadline, "SCShareableContent")
}

fn png(image: &CGImage) -> Result<Vec<u8>, String> {
    let data = CFMutableData::new(None, 0).ok_or("Cannot allocate PNG buffer")?;
    // ImageIO writes to the private buffer until finalize returns.
    unsafe {
        let destination =
            CGImageDestination::with_data(&data, &CFString::from_str("public.png"), 1, None)
                .ok_or("Cannot create PNG encoder")?;
        destination.add_image(image, None);
        if !destination.finalize() {
            return Err("PNG encoding failed".to_owned());
        }
    }
    Ok(data.to_vec())
}

fn screenshot(py: Python<'_>, target: Target, deadline: Instant) -> PyResult<Vec<u8>> {
    let content = snapshot(py, deadline)?;
    let filter = target.filter(&content.0)?;
    // Display contentRect can start at (0, 0) even on a negative-origin screen.
    // Only use its size here; global coordinates come from CGDisplayBounds.
    let size = unsafe { filter.contentRect() }.size;
    let scale = f64::from(unsafe { filter.pointPixelScale() });
    let width = (size.width * scale).round() as usize;
    let height = (size.height * scale).round() as usize;
    if width == 0 || height == 0 || width > u32::MAX as usize || height > u32::MAX as usize {
        return Err(PyRuntimeError::new_err(format!(
            "Invalid ScreenCaptureKit content size {size:?} at scale {scale}"
        )));
    }
    let config = unsafe {
        let config = SCStreamConfiguration::new();
        config.setWidth(width);
        config.setHeight(height);
        config.setShowsCursor(false);
        config.setIgnoreShadowsSingleWindow(true);
        config.setIgnoreShadowsDisplay(true);
        config.setIgnoreGlobalClipSingleWindow(true);
        config
    };
    let (tx, rx) = channel();
    let callback = RcBlock::new(move |image: *mut CGImage, error: *mut NSError| {
        // Encode while the callback owns the image. A late completion only
        // drops its bytes if Python has already stopped waiting.
        let result = autoreleasepool(|_| unsafe {
            if let Some(error) = error.as_ref() {
                return Err(failure(error));
            }
            let image = image.as_ref().ok_or("No image returned")?;
            let actual = (CGImage::width(Some(image)), CGImage::height(Some(image)));
            if actual != (width, height) {
                return Err(format!(
                    "Expected {width}x{height} pixels, received {actual:?}"
                ));
            }
            png(image)
        });
        let _ = tx.send(result);
    });
    py.check_signals()?;
    if Instant::now() >= deadline {
        return Err(PyTimeoutError::new_err("Screenshot preparation timed out"));
    }
    unsafe {
        SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(
            &filter,
            &config,
            Some(&callback),
        )
    };
    drop(callback);
    wait(py, rx, deadline, "SCScreenshotManager")
}

/// Return PNG bytes for a window and its owner PID, or a display with optional PID filters.
#[pyfunction(signature = (window_id=0, display_id=0, pid=0, exclude_pid=0))]
pub(super) fn capture(
    py: Python<'_>,
    window_id: u32,
    display_id: u32,
    pid: i32,
    exclude_pid: i32,
) -> PyResult<Vec<u8>> {
    if pid < 0 || exclude_pid < 0 || (pid != 0 && pid == exclude_pid) {
        return Err(PyValueError::new_err("Invalid or conflicting PID filters"));
    }
    let target = match (window_id, display_id) {
        (id, 0) if id != 0 && pid > 0 => Target::Window { id, owner: pid },
        (0, id) if id != 0 => Target::Display {
            id,
            include: pid,
            exclude: exclude_pid,
        },
        _ => {
            return Err(PyValueError::new_err(
                "Specify window_id with pid, or display_id",
            ));
        }
    };
    super::desktop()?;
    if !CGPreflightScreenCaptureAccess() {
        return Err(PyPermissionError::new_err(
            "Screen recording access is not granted",
        ));
    }
    autoreleasepool(|_| screenshot(py, target, Instant::now() + Duration::from_secs(5)))
}
