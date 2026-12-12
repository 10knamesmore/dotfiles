mod control;
mod input;

use objc2_core_foundation::{CFBoolean, CFString, CFType};
use objc2_core_graphics::{
    CGGetOnlineDisplayList, CGMainDisplayID, CGPreflightPostEventAccess,
    CGPreflightScreenCaptureAccess, CGSessionCopyCurrentDictionary,
};
use pyo3::{exceptions::PyRuntimeError, prelude::*};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SessionGetInfo(caller: u32, session: *mut u32, attributes: *mut u32) -> i32;
}

#[pyfunction]
fn initialize() -> PyResult<()> {
    let mut id = 0;
    let mut attributes = 0;
    // AppKit can abort the process if the login session lacks graphic access.
    if unsafe { libc::pthread_main_np() } == 0
        || unsafe { SessionGetInfo(u32::MAX, &mut id, &mut attributes) } != 0
        || attributes & 0x10 == 0
    {
        return Err(PyRuntimeError::new_err(
            "connect on the main thread of a graphical login session",
        ));
    }
    // SCContentFilter requires a WindowServer connection even without NSApplication.
    let mut count = 0;
    if unsafe { CGGetOnlineDisplayList(0, std::ptr::null_mut(), &mut count) }.0 != 0
        || count == 0
        || CGMainDisplayID() == 0
    {
        return Err(PyRuntimeError::new_err("no online display"));
    }
    check_session()
}

#[pyfunction]
fn check_session() -> PyResult<()> {
    let session = CGSessionCopyCurrentDictionary()
        .ok_or_else(|| PyRuntimeError::new_err("no WindowServer session"))?;
    let flag = |key| {
        // The CGSession dictionary uses CFString keys and CF objects.
        unsafe { session.cast_unchecked::<CFString, CFType>() }
            .get(&CFString::from_str(key))
            .and_then(|value| value.downcast::<CFBoolean>().ok())
            .is_some_and(|value| value.as_bool())
    };
    if !flag("kCGSSessionOnConsoleKey") || flag("CGSSessionScreenIsLocked") {
        return Err(PyRuntimeError::new_err("desktop is locked or switched out"));
    }
    Ok(())
}

#[pyfunction]
fn permissions() -> (bool, bool, bool, bool) {
    (
        unsafe { AXIsProcessTrusted() },
        CGPreflightPostEventAccess(),
        CGPreflightScreenCaptureAccess(),
        input::window_stamp().is_some(),
    )
}

#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(initialize, m)?)?;
    m.add_function(wrap_pyfunction!(check_session, m)?)?;
    m.add_function(wrap_pyfunction!(permissions, m)?)?;
    m.add_class::<control::Route>()?;
    pi_access::register(m)?;
    pi_display::register(m)
}
