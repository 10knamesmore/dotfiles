use std::collections::BTreeSet;

use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect,
};
use objc2_core_graphics::{
    CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
    kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowLayer, kCGWindowName, kCGWindowNumber,
    kCGWindowOwnerPID,
};
use pyo3::exceptions::{PyLookupError, PyRuntimeError};
use pyo3::prelude::*;
use pyo3::types::PyDict;

type Window = CFDictionary<CFString, CFType>;

fn snapshot(option: CGWindowListOption, id: u32) -> PyResult<CFRetained<CFArray<Window>>> {
    let list = CGWindowListCopyWindowInfo(option, id)
        .ok_or_else(|| PyRuntimeError::new_err("Quartz window list unavailable"))?;
    // CGWindowListCopyWindowInfo returns CFString-keyed dictionaries.
    Ok(unsafe { CFRetained::cast_unchecked(list) })
}

pub fn check_owner(pid: i32, id: u32) -> PyResult<()> {
    if let Some(window) = snapshot(CGWindowListOption::OptionIncludingWindow, id)?.get(0)
        && number(&window, unsafe { kCGWindowOwnerPID })? == i64::from(pid)
    {
        return Ok(());
    }
    Err(PyLookupError::new_err(format!(
        "PID {pid} does not own Quartz window {id}"
    )))
}

fn number(window: &Window, key: &CFString) -> PyResult<i64> {
    window
        .get(key)
        .and_then(|v| v.downcast_ref::<CFNumber>()?.as_i64())
        .ok_or_else(|| PyRuntimeError::new_err(format!("invalid Quartz window field: {key}")))
}

fn bounds(window: &Window) -> PyResult<(f64, f64, f64, f64)> {
    let mut rect = CGRect::default();
    let bounds = window
        .get(unsafe { kCGWindowBounds })
        .and_then(|v| v.downcast::<CFDictionary>().ok())
        .ok_or_else(|| PyRuntimeError::new_err("missing Quartz window bounds"))?;
    if !unsafe { CGRectMakeWithDictionaryRepresentation(Some(&bounds), &mut rect) } {
        return Err(PyRuntimeError::new_err("invalid Quartz window bounds"));
    }
    Ok((
        rect.origin.x,
        rect.origin.y,
        rect.size.width,
        rect.size.height,
    ))
}

/// On-screen windows front to back, then off-screen windows in Quartz order.
#[pyfunction(signature = (window_id=0))]
pub fn windows(py: Python<'_>, window_id: u32) -> PyResult<Vec<Bound<'_, PyDict>>> {
    let mut result = Vec::new();
    let mut seen = BTreeSet::new();
    // Quartz guarantees z-order only for OptionOnScreenOnly. A window can
    // leave the screen between snapshots, so keep the first occurrence.
    let options: &[_] = if window_id == 0 {
        &[
            CGWindowListOption::OptionOnScreenOnly,
            CGWindowListOption::OptionAll,
        ]
    } else {
        &[CGWindowListOption::OptionIncludingWindow]
    };
    for &option in options {
        for window in snapshot(option, window_id)?.iter() {
            let onscreen = window
                .get(unsafe { kCGWindowIsOnscreen })
                .and_then(|v| v.downcast_ref::<CFBoolean>().map(CFBoolean::as_bool))
                .unwrap_or(false);
            if window_id == 0 && onscreen != (option == CGWindowListOption::OptionOnScreenOnly) {
                continue;
            }
            let id = number(&window, unsafe { kCGWindowNumber })?;
            if !seen.insert(id) {
                continue;
            }
            let title = window
                .get(unsafe { kCGWindowName })
                .and_then(|v| v.downcast_ref::<CFString>().map(ToString::to_string))
                .unwrap_or_default();
            let entry = PyDict::new(py);
            entry.set_item("id", id)?;
            entry.set_item("pid", number(&window, unsafe { kCGWindowOwnerPID })?)?;
            entry.set_item("layer", number(&window, unsafe { kCGWindowLayer })?)?;
            entry.set_item("title", title)?;
            entry.set_item("bounds", bounds(&window)?)?;
            entry.set_item("onscreen", onscreen)?;
            result.push(entry);
        }
    }
    Ok(result)
}
