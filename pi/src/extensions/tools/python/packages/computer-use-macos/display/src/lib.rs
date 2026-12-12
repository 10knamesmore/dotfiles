mod capture;
mod virtual_display;

use std::sync::atomic::{AtomicBool, Ordering};

use objc2::MainThreadMarker;
use objc2_core_graphics::{
    CGDisplayBounds, CGDisplayCopyDisplayMode, CGDisplayIsActive, CGDisplayMode,
    CGDisplayPixelsWide, CGError, CGGetOnlineDisplayList, CGMainDisplayID,
};
use pyo3::exceptions::PyRuntimeError;
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};

/// Register the display primitives without opening a WindowServer connection.
pub fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(displays, m)?)?;
    m.add_function(wrap_pyfunction!(capture::capture, m)?)?;
    m.add_function(wrap_pyfunction!(virtual_display::virtual_supported, m)?)?;
    m.add_class::<virtual_display::VirtualDisplay>()
}

fn online_displays() -> PyResult<Vec<u32>> {
    let mut ids = vec![0; 8];
    loop {
        let mut count = 0;
        // CG writes at most the supplied capacity. Retry a full buffer on hot-plug.
        let status =
            unsafe { CGGetOnlineDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
        if status != CGError::Success {
            return Err(PyRuntimeError::new_err(format!(
                "CGGetOnlineDisplayList failed: {status:?}"
            )));
        }
        if (count as usize) < ids.len() {
            ids.truncate(count as usize);
            return Ok(ids);
        }
        ids.resize(ids.len() * 2, 0);
    }
}

fn desktop() -> PyResult<(Vec<u32>, u32)> {
    // SCContentFilter can abort the whole worker with CGS_REQUIRE_INIT if the
    // first connection to WindowServer hasn't been made on the main thread.
    static INITIALIZED: AtomicBool = AtomicBool::new(false);
    if !INITIALIZED.load(Ordering::Acquire) && MainThreadMarker::new().is_none() {
        return Err(PyRuntimeError::new_err(
            "Call displays() on the main thread before using the desktop from another thread",
        ));
    }
    let ids = online_displays()?;
    let main = CGMainDisplayID();
    if main == 0 || !ids.contains(&main) {
        return Err(PyRuntimeError::new_err("No online main display"));
    }
    INITIALIZED.store(true, Ordering::Release);
    Ok((ids, main))
}

fn display_scale(id: u32) -> PyResult<f64> {
    if let Some(mode) = CGDisplayCopyDisplayMode(id) {
        let points = CGDisplayMode::width(Some(&mode));
        let pixels = CGDisplayMode::pixel_width(Some(&mode));
        if points > 0 && pixels > 0 {
            return Ok(pixels as f64 / points as f64);
        }
    }
    // A virtual display can have valid bounds and a backing scale but no CGDisplayMode.
    if let Some(mtm) = MainThreadMarker::new()
        && let Some(scale) = objc2::rc::autoreleasepool(|_| virtual_display::screen_scale(mtm, id))
    {
        return Ok(scale);
    }
    let width = CGDisplayBounds(id).size.width;
    let pixels = CGDisplayPixelsWide(id);
    if width > 0. && pixels > 0 {
        return Ok(pixels as f64 / width);
    }
    Err(PyRuntimeError::new_err(format!(
        "No valid display mode for display {id}"
    )))
}

/// List active displays in global Quartz points, with backing pixels per point.
#[pyfunction]
fn displays(py: Python<'_>) -> PyResult<Bound<'_, PyList>> {
    let (ids, main) = desktop()?;
    let result = PyList::empty(py);
    for id in ids.into_iter().filter(|&id| CGDisplayIsActive(id)) {
        let rect = CGDisplayBounds(id);
        let bounds = (
            rect.origin.x,
            rect.origin.y,
            rect.size.width,
            rect.size.height,
        );
        let item = PyDict::new(py);
        item.set_item("id", id)?;
        item.set_item("bounds", bounds)?;
        item.set_item("scale", display_scale(id)?)?;
        item.set_item("main", id == main)?;
        result.append(item)?;
    }
    Ok(result)
}
