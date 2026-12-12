mod ffi;
mod observer;
mod value;

use std::ptr;
use std::time::{Duration, Instant};

use objc2_core_foundation::{CFArray, CFBoolean, CFGetTypeID, CFRetained, CFString, CFType};
use pyo3::exceptions::{PyLookupError, PyRuntimeError, PyTimeoutError, PyTypeError, PyValueError};
use pyo3::prelude::*;

use ffi::*;
pub use observer::AxObserver;

const MESSAGE_SECONDS: f32 = 0.5;

#[pyfunction]
pub fn ax_app(pid: i32) -> PyResult<AxElement> {
    if pid <= 0 {
        return Err(PyValueError::new_err("expected a positive PID"));
    }
    AxElement::new(unsafe { owned(AXUIElementCreateApplication(pid))? })
}

/// Resolve a Quartz window ID against the current AXWindows of one PID.
#[pyfunction]
pub fn ax_window(pid: i32, id: u32) -> PyResult<AxElement> {
    if id == 0 {
        return Err(PyValueError::new_err("expected a nonzero Quartz window ID"));
    }
    let app = ax_app(pid)?;
    let missing =
        || PyLookupError::new_err(format!("window {id} not found in AXWindows of PID {pid}"));
    let windows = app.copy("AXWindows", false)?.ok_or_else(missing)?;
    let mut first_error = None;
    let deadline = Instant::now() + Duration::from_secs(2);
    for candidate in array(&windows)?.iter() {
        if Instant::now() >= deadline {
            return Err(PyTimeoutError::new_err("AXWindows lookup timed out"));
        }
        let window = AxElement::new(candidate)?;
        match window_number(&window) {
            Ok(Some(number)) if number == id && window.pid()? == pid => return Ok(window),
            Err(err) if first_error.is_none() => first_error = Some(err),
            _ => {}
        }
    }
    Err(first_error.unwrap_or_else(missing))
}

/// Hit-test a global Quartz point, including any covering application.
#[pyfunction]
pub fn ax_at(x: f32, y: f32) -> PyResult<AxElement> {
    if !x.is_finite() || !y.is_finite() {
        return Err(PyValueError::new_err("expected finite global coordinates"));
    }
    let system = unsafe { owned(AXUIElementCreateSystemWide())? };
    // On the system-wide object the timeout affects the entire process.
    // Restore the default before propagating either success or failure.
    check(
        unsafe { AXUIElementSetMessagingTimeout(&system, MESSAGE_SECONDS) },
        "AX timeout",
    )?;
    let mut hit = ptr::null_mut();
    let status = unsafe { AXUIElementCopyElementAtPosition(&system, x, y, &mut hit) };
    let reset = unsafe { AXUIElementSetMessagingTimeout(&system, 0.) };
    check(status, "AXUIElementCopyElementAtPosition")?;
    let object = unsafe { owned(hit)? };
    check(reset, "restore AX timeout")?;
    AxElement::new(object)
}

fn array(value: &CFType) -> PyResult<&CFArray<CFType>> {
    let items = value
        .downcast_ref::<CFArray>()
        .ok_or_else(|| PyTypeError::new_err("expected an AX array"))?;
    // AX arrays hold CF objects, including heterogeneous attribute values.
    Ok(unsafe { items.cast_unchecked() })
}

fn string(value: &CFType) -> PyResult<String> {
    value
        .downcast_ref::<CFString>()
        .map(ToString::to_string)
        .ok_or_else(|| PyTypeError::new_err("expected an AX string"))
}

/// A retained AX reference, usable on its creating thread until the target invalidates it.
#[pyclass(module = "computer_use._native", frozen, unsendable)]
pub struct AxElement {
    object: CFRetained<CFType>,
}

impl AxElement {
    fn new(object: CFRetained<CFType>) -> PyResult<Self> {
        if CFGetTypeID(Some(&object)) != unsafe { AXUIElementGetTypeID() } {
            return Err(PyTypeError::new_err("expected an AXUIElement"));
        }
        // Equal AX references don't share a messaging timeout.
        check(
            unsafe { AXUIElementSetMessagingTimeout(&object, MESSAGE_SECONDS) },
            "AX timeout",
        )?;
        Ok(Self { object })
    }

    fn names(&self, copy: CopyNames, operation: &str) -> PyResult<Vec<String>> {
        let mut output = ptr::null_mut();
        check(unsafe { copy(&self.object, &mut output) }, operation)?;
        let names = unsafe { owned(output)? };
        array(&names)?.iter().map(|name| string(&name)).collect()
    }

    fn copy(&self, name: &str, optional: bool) -> PyResult<Option<CFRetained<CFType>>> {
        let mut output = ptr::null_mut();
        let status = unsafe {
            AXUIElementCopyAttributeValue(&self.object, &CFString::from_str(name), &mut output)
        };
        if status == NO_VALUE || (optional && status == UNSUPPORTED) {
            return Ok(None);
        }
        check(status, name)?;
        unsafe { owned(output) }.map(Some)
    }

    fn element(&self, name: &str) -> PyResult<Option<Self>> {
        self.copy(name, true)?.map(Self::new).transpose()
    }

    pub(crate) fn focused_window(&self) -> PyResult<Option<Self>> {
        self.copy("AXFocusedWindow", false)?
            .map(Self::new)
            .transpose()
    }

    pub(crate) fn raise(&self, check_grant: &Bound<'_, PyAny>) -> PyResult<()> {
        self.perform("AXRaise")?;
        // Ordering alone can leave another window of the same app as main.
        let name = CFString::from_static_str("AXMain");
        let mut writable = 0;
        let status = unsafe { AXUIElementIsAttributeSettable(&self.object, &name, &mut writable) };
        if status != UNSUPPORTED {
            check(status, "AXMain")?;
            if writable != 0 {
                check_grant.call0()?;
                check(
                    unsafe {
                        AXUIElementSetAttributeValue(&self.object, &name, CFBoolean::new(true))
                    },
                    "AXMain",
                )?;
            }
        }
        Ok(())
    }

    fn role(&self) -> PyResult<String> {
        let role = self
            .copy("AXRole", false)?
            .ok_or_else(|| PyRuntimeError::new_err("element has no AXRole"))?;
        string(&role)
    }

    fn secure(&self) -> PyResult<bool> {
        if self.role()? == "AXSecureTextField" {
            return Ok(true);
        }
        if let Some(subrole) = self.copy("AXSubrole", true)?
            && string(&subrole)? == "AXSecureTextField"
        {
            return Ok(true);
        }
        if let Some(protected) = self.copy("AXProtectedContent", true)? {
            return protected
                .downcast_ref::<CFBoolean>()
                .map(|v| v.as_bool())
                .ok_or_else(|| PyTypeError::new_err("invalid AXProtectedContent"));
        }
        Ok(false)
    }
}

#[pymethods]
impl AxElement {
    #[getter]
    fn pid(&self) -> PyResult<i32> {
        let mut pid = 0;
        check(
            unsafe { AXUIElementGetPid(&self.object, &mut pid) },
            "AXUIElementGetPid",
        )?;
        Ok(pid)
    }

    #[getter]
    fn window_id(&self) -> PyResult<Option<u32>> {
        match self.role()?.as_str() {
            "AXWindow" | "AXSheet" | "AXDrawer" => return window_number(self),
            "AXApplication" => return Ok(None),
            _ => {}
        }
        // AXWindow points at the attaching window even inside a sheet or drawer.
        for name in ["AXTopLevelUIElement", "AXWindow"] {
            if let Some(window) = self.element(name)? {
                return window_number(&window);
            }
        }
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut parent = self.element("AXParent")?;
        for _ in 0..40 {
            let Some(current) = parent else {
                return Ok(None);
            };
            if Instant::now() >= deadline {
                return Err(PyTimeoutError::new_err("AXParent lookup timed out"));
            }
            match current.role()?.as_str() {
                "AXWindow" | "AXSheet" | "AXDrawer" => return window_number(&current),
                "AXApplication" => return Ok(None),
                _ => parent = current.element("AXParent")?,
            }
        }
        Ok(None)
    }

    #[getter]
    fn attributes(&self) -> PyResult<Vec<String>> {
        self.names(
            AXUIElementCopyAttributeNames,
            "AXUIElementCopyAttributeNames",
        )
    }

    #[getter]
    fn actions(&self) -> PyResult<Vec<String>> {
        self.names(AXUIElementCopyActionNames, "AXUIElementCopyActionNames")
    }

    /// Missing values and protected text return None. Unsupported attributes raise NotImplementedError.
    fn get(&self, py: Python<'_>, name: &str) -> PyResult<Py<PyAny>> {
        if matches!(
            name,
            "AXValue"
                | "AXValueDescription"
                | "AXSelectedText"
                | "AXMarkedText"
                | "AXText"
                | "AXVisibleText"
                | "AXAttributedString"
                | "AXStringValue"
                | "AXContents"
        ) && self.secure()?
        {
            return Ok(py.None());
        }
        match self.copy(name, false)? {
            Some(value) => value::decode(py, value, 0),
            None => Ok(py.None()),
        }
    }

    fn set(&self, name: &str, value: &Bound<'_, PyAny>) -> PyResult<()> {
        let encoded = value::encode(name, value, 0)?;
        check(
            unsafe {
                AXUIElementSetAttributeValue(&self.object, &CFString::from_str(name), &encoded)
            },
            name,
        )
    }

    fn writable(&self, name: &str) -> PyResult<bool> {
        let mut writable = 0;
        check(
            unsafe {
                AXUIElementIsAttributeSettable(
                    &self.object,
                    &CFString::from_str(name),
                    &mut writable,
                )
            },
            name,
        )?;
        Ok(writable != 0)
    }

    fn perform(&self, action: &str) -> PyResult<()> {
        check(
            unsafe { AXUIElementPerformAction(&self.object, &CFString::from_str(action)) },
            action,
        )
    }

    pub(crate) fn same(&self, other: &Self) -> bool {
        self.object == other.object
    }
}
