use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::OnceLock;

use objc2_core_foundation::{CFRetained, CFRunLoopSource, CFString, CFType, CFTypeID};
use pyo3::exceptions::{
    PyLookupError, PyNotImplementedError, PyPermissionError, PyReferenceError, PyRuntimeError,
    PyValueError,
};
use pyo3::prelude::*;

pub const UNSUPPORTED: i32 = -25205;
pub const NOTIFICATION_UNSUPPORTED: i32 = -25207;
pub const NO_VALUE: i32 = -25212;

pub fn check(code: i32, operation: &str) -> PyResult<()> {
    if code == 0 {
        return Ok(());
    }
    let msg = format!("{operation}: AX error {code}");
    Err(match code {
        -25201 => PyValueError::new_err(format!("{msg} (illegal argument)")),
        -25202 => PyReferenceError::new_err(format!("{msg} (invalid element)")),
        -25204 => PyRuntimeError::new_err(format!(
            "{msg} (cannot complete: timeout or messaging failure; a mutation may have taken effect)"
        )),
        UNSUPPORTED | -25206 | -25208 | -25213 => PyNotImplementedError::new_err(msg),
        -25211 => PyPermissionError::new_err(format!("{msg} (accessibility disabled)")),
        NO_VALUE => PyLookupError::new_err(format!("{msg} (no value)")),
        _ => PyRuntimeError::new_err(msg),
    })
}

/// # Safety
/// `ptr` must be null or the owned result of a CF Create/Copy operation.
pub unsafe fn owned(ptr: *mut CFType) -> PyResult<CFRetained<CFType>> {
    let ptr =
        NonNull::new(ptr).ok_or_else(|| PyRuntimeError::new_err("AX returned a null object"))?;
    Ok(unsafe { CFRetained::from_raw(ptr) })
}

pub type CopyNames = unsafe extern "C" fn(&CFType, *mut *mut CFType) -> i32;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    pub fn AXUIElementCreateApplication(pid: i32) -> *mut CFType;
    pub fn AXUIElementCreateSystemWide() -> *mut CFType;
    pub fn AXUIElementGetTypeID() -> CFTypeID;
    pub fn AXUIElementGetPid(element: &CFType, pid: *mut i32) -> i32;
    pub fn AXUIElementSetMessagingTimeout(element: &CFType, seconds: f32) -> i32;
    pub fn AXUIElementCopyElementAtPosition(
        system: &CFType,
        x: f32,
        y: f32,
        element: *mut *mut CFType,
    ) -> i32;
    pub fn AXUIElementCopyAttributeNames(element: &CFType, names: *mut *mut CFType) -> i32;
    pub fn AXUIElementCopyActionNames(element: &CFType, names: *mut *mut CFType) -> i32;
    pub fn AXUIElementCopyAttributeValue(
        element: &CFType,
        name: &CFString,
        value: *mut *mut CFType,
    ) -> i32;
    pub fn AXUIElementSetAttributeValue(element: &CFType, name: &CFString, value: &CFType) -> i32;
    pub fn AXUIElementIsAttributeSettable(
        element: &CFType,
        name: &CFString,
        writable: *mut u8,
    ) -> i32;
    pub fn AXUIElementPerformAction(element: &CFType, name: &CFString) -> i32;
    pub fn AXObserverCreate(
        pid: i32,
        callback: unsafe extern "C" fn(&CFType, &CFType, &CFString, *mut c_void),
        observer: *mut *mut CFType,
    ) -> i32;
    pub fn AXObserverGetRunLoopSource(observer: &CFType) -> &CFRunLoopSource;
    pub fn AXObserverAddNotification(
        observer: &CFType,
        element: &CFType,
        notification: &CFString,
        context: *mut c_void,
    ) -> i32;
    pub fn AXObserverRemoveNotification(
        observer: &CFType,
        element: &CFType,
        notification: &CFString,
    ) -> i32;
    pub fn AXValueGetTypeID() -> CFTypeID;
    pub fn AXValueGetType(value: &CFType) -> u32;
    pub fn AXValueGetValue(value: &CFType, kind: u32, data: *mut c_void) -> u8;
    pub fn AXValueCreate(kind: u32, data: *const c_void) -> *mut CFType;
}

type GetWindow = unsafe extern "C" fn(&CFType, *mut u32) -> i32;

pub fn window_number(window: &super::AxElement) -> PyResult<Option<u32>> {
    static GET_WINDOW: OnceLock<Option<GetWindow>> = OnceLock::new();
    let get = GET_WINDOW
        .get_or_init(|| unsafe {
            let ptr = libc::dlsym(libc::RTLD_DEFAULT, c"_AXUIElementGetWindow".as_ptr());
            NonNull::new(ptr)
                .map(|symbol| std::mem::transmute::<*mut c_void, GetWindow>(symbol.as_ptr()))
        })
        .ok_or_else(|| PyNotImplementedError::new_err("_AXUIElementGetWindow unavailable"))?;
    let mut id = 0;
    let status = unsafe { get(&window.object, &mut id) };
    if status == NO_VALUE {
        return Ok(None);
    }
    check(status, "_AXUIElementGetWindow")?;
    Ok((id != 0).then_some(id))
}
