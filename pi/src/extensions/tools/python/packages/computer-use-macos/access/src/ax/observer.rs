use std::cell::RefCell;
use std::collections::VecDeque;
use std::ffi::c_void;
use std::ptr;
use std::rc::Rc;
use std::time::{Duration, Instant};

use objc2::{MainThreadMarker, rc::autoreleasepool};
use objc2_core_foundation::{CFRetained, CFRunLoop, CFString, CFType, kCFRunLoopDefaultMode};
use pyo3::exceptions::{PyReferenceError, PyRuntimeError, PyValueError};
use pyo3::prelude::*;

use super::AxElement;
use super::ffi::*;

type Pending = RefCell<VecDeque<String>>;

unsafe extern "C" fn notified(
    _: &CFType,
    _: &CFType,
    notification: &CFString,
    context: *mut c_void,
) {
    // Only the main run loop delivers callbacks. Registration keeps the Rc
    // allocation alive until the source is detached and the observer released.
    let pending = unsafe { &*context.cast::<Pending>() };
    let name = notification.to_string();
    // These are invalidations. Bound the queue by the number of subscriptions
    // while other desktop calls pump the same run loop between REPL cells.
    let mut pending = pending.borrow_mut();
    if !pending.contains(&name) {
        pending.push_back(name);
    }
}

struct Registration {
    observer: CFRetained<CFType>,
    element: CFRetained<CFType>,
    run_loop: CFRetained<CFRunLoop>,
    names: Vec<CFRetained<CFString>>,
    pending: Rc<Pending>,
}

impl Drop for Registration {
    fn drop(&mut self) {
        let source = unsafe { AXObserverGetRunLoopSource(&self.observer) };
        self.run_loop
            .remove_source(Some(source), unsafe { kCFRunLoopDefaultMode });
        // The target may already have exited. Delivery has stopped locally.
        for name in &self.names {
            unsafe { AXObserverRemoveNotification(&self.observer, &self.element, name) };
        }
    }
}

/// Main-thread subscription to notifications from one AX element.
#[pyclass(module = "computer_use._native", unsendable)]
pub struct AxObserver {
    registration: Option<Registration>,
}

#[pymethods]
impl AxObserver {
    #[new]
    fn new(py: Python<'_>, element: &AxElement, notifications: Vec<String>) -> PyResult<Self> {
        MainThreadMarker::new()
            .ok_or_else(|| PyRuntimeError::new_err("AX observers require the main thread"))?;
        let run_loop = CFRunLoop::main()
            .ok_or_else(|| PyRuntimeError::new_err("main run loop unavailable"))?;
        let mut observer = ptr::null_mut();
        check(
            unsafe { AXObserverCreate(element.pid()?, notified, &mut observer) },
            "AXObserverCreate",
        )?;
        let mut registration = Registration {
            observer: unsafe { owned(observer)? },
            element: element.object.clone(),
            run_loop,
            names: Vec::new(),
            pending: Rc::default(),
        };
        let source = unsafe { AXObserverGetRunLoopSource(&registration.observer) };
        registration
            .run_loop
            .add_source(Some(source), unsafe { kCFRunLoopDefaultMode });
        let context = Rc::as_ptr(&registration.pending).cast_mut().cast();
        for name in notifications {
            py.check_signals()?;
            let notification = CFString::from_str(&name);
            let status = unsafe {
                AXObserverAddNotification(
                    &registration.observer,
                    &registration.element,
                    &notification,
                    context,
                )
            };
            if status != NOTIFICATION_UNSUPPORTED {
                check(status, &format!("AXObserverAddNotification({name})"))?;
                registration.names.push(notification);
            }
        }
        Ok(Self {
            registration: Some(registration),
        })
    }

    /// Registered names in request order, or an empty list after close().
    #[getter]
    fn supported(&self) -> Vec<String> {
        self.registration
            .iter()
            .flat_map(|r| &r.names)
            .map(ToString::to_string)
            .collect()
    }

    /// Return one notification or None after timeout seconds. Zero polls once.
    fn wait(&self, py: Python<'_>, timeout: f64) -> PyResult<Option<String>> {
        let registration = self
            .registration
            .as_ref()
            .ok_or_else(|| PyReferenceError::new_err("AX observer was closed"))?;
        let timeout = Duration::try_from_secs_f64(timeout)
            .map_err(|_| PyValueError::new_err("expected a finite, nonnegative timeout"))?;
        let start = Instant::now();
        py.check_signals()?;
        if let Some(name) = registration.pending.borrow_mut().pop_front() {
            return Ok(Some(name));
        }
        loop {
            // Other SDK calls also pump this loop. Never borrow the queue across
            // a run-loop turn, and return to Python regularly to service SIGINT.
            let seconds = timeout
                .saturating_sub(start.elapsed())
                .as_secs_f64()
                .min(0.05);
            py.detach(|| {
                autoreleasepool(|_| {
                    CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, seconds, true);
                })
            });
            py.check_signals()?;
            let next = registration.pending.borrow_mut().pop_front();
            if next.is_some() || start.elapsed() >= timeout {
                return Ok(next);
            }
        }
    }

    fn close(&mut self) {
        self.registration = None;
    }
}
