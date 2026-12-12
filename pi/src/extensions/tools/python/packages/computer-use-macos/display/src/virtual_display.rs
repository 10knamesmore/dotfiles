use std::ffi::CStr;
use std::time::{Duration, Instant};

use dispatch2::{DispatchQueue, DispatchQueueGlobalPriority, GlobalQueueIdentifier};
use objc2::encode::{EncodeArguments, EncodeReturn};
use objc2::rc::{Allocated, Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_app_kit::NSScreen;
use objc2_core_foundation::{CFRunLoop, CGPoint, CGSize, kCFRunLoopDefaultMode};
use objc2_core_graphics::{
    CGDisplayBounds, CGDisplayIsActive, CGDisplayIsInMirrorSet, CGDisplaySerialNumber,
    CGMainDisplayID,
};
use objc2_foundation::{NSArray, NSNumber, NSString, ns_string};
use pyo3::exceptions::{PyRuntimeError, PyTimeoutError, PyValueError};
use pyo3::prelude::*;

use super::{desktop, display_scale, online_displays};

struct Classes {
    descriptor: &'static AnyClass,
    mode: &'static AnyClass,
    settings: &'static AnyClass,
    display: &'static AnyClass,
}

fn class(name: &CStr) -> Result<&'static AnyClass, String> {
    AnyClass::get(name).ok_or_else(|| format!("Missing private class {name:?}"))
}

fn verify<A: EncodeArguments, R: EncodeReturn>(class: &AnyClass, sel: Sel) -> Result<(), String> {
    class
        .verify_sel::<A, R>(sel)
        .map_err(|error| format!("{class} {sel}: {error}"))
}

// Check private method encodings as well as availability before any allocation.
fn classes() -> Result<Classes, String> {
    let descriptor = class(c"CGVirtualDisplayDescriptor")?;
    let mode = class(c"CGVirtualDisplayMode")?;
    let settings = class(c"CGVirtualDisplaySettings")?;
    let display = class(c"CGVirtualDisplay")?;
    for cls in [descriptor, settings] {
        verify::<(), *mut AnyObject>(cls.metaclass(), sel!(new))?;
    }
    for cls in [mode, display] {
        verify::<(), *mut AnyObject>(cls.metaclass(), sel!(alloc))?;
    }
    for sel in [
        sel!(setMaxPixelsWide:),
        sel!(setMaxPixelsHigh:),
        sel!(setVendorID:),
        sel!(setProductID:),
        sel!(setSerialNum:),
    ] {
        verify::<(u32,), ()>(descriptor, sel)?;
    }
    for sel in [
        sel!(setWhitePoint:),
        sel!(setRedPrimary:),
        sel!(setGreenPrimary:),
        sel!(setBluePrimary:),
    ] {
        verify::<(CGPoint,), ()>(descriptor, sel)?;
    }
    verify::<(CGSize,), ()>(descriptor, sel!(setSizeInMillimeters:))?;
    verify::<(&NSString,), ()>(descriptor, sel!(setName:))?;
    verify::<(&DispatchQueue,), ()>(descriptor, sel!(setQueue:))?;
    verify::<(u32, u32, f64), *mut AnyObject>(mode, sel!(initWithWidth:height:refreshRate:))?;
    verify::<(u32,), ()>(settings, sel!(setHiDPI:))?;
    verify::<(&NSArray,), ()>(settings, sel!(setModes:))?;
    verify::<(&AnyObject,), *mut AnyObject>(display, sel!(initWithDescriptor:))?;
    verify::<(&AnyObject,), Bool>(display, sel!(applySettings:))?;
    verify::<(), u32>(display, sel!(displayID))?;
    Ok(Classes {
        descriptor,
        mode,
        settings,
        display,
    })
}

/// Check the private CoreGraphics API without creating a display.
#[pyfunction]
pub(super) fn virtual_supported() -> bool {
    classes().is_ok()
}

fn create(width: u32, height: u32, serial: u32) -> PyResult<(Retained<AnyObject>, u32)> {
    let classes = classes().map_err(PyRuntimeError::new_err)?;
    let queue = DispatchQueue::global_queue(GlobalQueueIdentifier::Priority(
        DispatchQueueGlobalPriority::Default,
    ));
    let mm_per_pixel = 25.4 / 110.0;
    let size = CGSize::new(width as f64 * mm_per_pixel, height as f64 * mm_per_pixel);
    // All selectors below have been checked against the runtime ABI in classes().
    unsafe {
        let descriptor: Option<Retained<AnyObject>> = msg_send![classes.descriptor, new];
        let descriptor = descriptor
            .ok_or_else(|| PyRuntimeError::new_err("CGVirtualDisplayDescriptor init failed"))?;
        let _: () = msg_send![&*descriptor, setQueue: &*queue];
        let _: () = msg_send![&*descriptor, setName: ns_string!("Pi Virtual Display")];
        let _: () = msg_send![&*descriptor, setVendorID: 0x5059u32];
        let _: () = msg_send![&*descriptor, setProductID: 1u32];
        let _: () = msg_send![&*descriptor, setSerialNum: serial];
        let _: () = msg_send![&*descriptor, setMaxPixelsWide: width];
        let _: () = msg_send![&*descriptor, setMaxPixelsHigh: height];
        let _: () = msg_send![&*descriptor, setSizeInMillimeters: size];
        // sRGB primaries and D65 white.
        let _: () = msg_send![&*descriptor, setWhitePoint: CGPoint::new(0.3127, 0.3290)];
        let _: () = msg_send![&*descriptor, setRedPrimary: CGPoint::new(0.64, 0.33)];
        let _: () = msg_send![&*descriptor, setGreenPrimary: CGPoint::new(0.30, 0.60)];
        let _: () = msg_send![&*descriptor, setBluePrimary: CGPoint::new(0.15, 0.06)];

        let alloc: Allocated<AnyObject> = msg_send![classes.mode, alloc];
        let mode: Option<Retained<AnyObject>> =
            msg_send![alloc, initWithWidth: width, height: height, refreshRate: 60.0f64];
        let mode =
            mode.ok_or_else(|| PyRuntimeError::new_err("CGVirtualDisplayMode init failed"))?;
        let modes = NSArray::from_slice(&[&*mode]);
        let settings: Option<Retained<AnyObject>> = msg_send![classes.settings, new];
        let settings = settings
            .ok_or_else(|| PyRuntimeError::new_err("CGVirtualDisplaySettings init failed"))?;
        let _: () = msg_send![&*settings, setHiDPI: 0u32];
        let _: () = msg_send![&*settings, setModes: &*modes];

        let alloc: Allocated<AnyObject> = msg_send![classes.display, alloc];
        let display: Option<Retained<AnyObject>> =
            msg_send![alloc, initWithDescriptor: &*descriptor];
        let display =
            display.ok_or_else(|| PyRuntimeError::new_err("CGVirtualDisplay init failed"))?;
        let applied: bool = msg_send![&*display, applySettings: &*settings];
        if !applied {
            return Err(PyRuntimeError::new_err(format!(
                "CGVirtualDisplay rejected {width}x{height} at 60 Hz"
            )));
        }
        let id: u32 = msg_send![&*display, displayID];
        Ok((display, id))
    }
}

pub(super) fn screen_scale(mtm: MainThreadMarker, id: u32) -> Option<f64> {
    let bounds = CGDisplayBounds(id);
    // AppKit's global Y axis starts at the bottom of the main screen.
    let top = CGDisplayBounds(CGMainDisplayID()).size.height;
    NSScreen::screens(mtm).iter().find_map(|screen| {
        let device = screen.deviceDescription();
        let number = device.objectForKey(ns_string!("NSScreenNumber"));
        let screen_id = number
            .as_ref()
            .and_then(|n| n.downcast_ref::<NSNumber>())
            .map(|n| n.unsignedIntValue());
        let frame = screen.frame();
        (screen_id == Some(id)
            && frame.size == bounds.size
            && frame.origin.x == bounds.origin.x
            && top - frame.origin.y - frame.size.height == bounds.origin.y)
            .then(|| screen.backingScaleFactor())
    })
}

fn wait_for_display(py: Python<'_>, id: u32, creating: Option<CGSize>) -> PyResult<()> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let online = online_displays()?.contains(&id);
        if let Some(size) = creating {
            if online
                && CGDisplayIsActive(id)
                && !CGDisplayIsInMirrorSet(id)
                && CGDisplayBounds(id).size == size
                && display_scale(id).ok() == Some(1.0)
            {
                return Ok(());
            }
        } else if !online {
            return Ok(());
        }
        if Instant::now() >= deadline {
            let action = if creating.is_some() {
                "ready"
            } else {
                "offline"
            };
            return Err(PyTimeoutError::new_err(format!(
                "Virtual display {id} did not become {action}: online={online}, active={}, mirrored={}, bounds={:?}, scale={:?}, pixels={}, screens={:?}",
                CGDisplayIsActive(id),
                CGDisplayIsInMirrorSet(id),
                CGDisplayBounds(id),
                display_scale(id).ok(),
                objc2_core_graphics::CGDisplayPixelsWide(id),
                MainThreadMarker::new().map(|m| NSScreen::screens(m)
                    .iter()
                    .map(|s| s.frame())
                    .collect::<Vec<_>>())
            )));
        }
        py.check_signals()?;
        // The worker has no NSApplication event loop. Give the main run loop
        // a bounded turn to deliver display-change notifications to NSScreen.
        py.detach(|| {
            if MainThreadMarker::new().is_some() {
                CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, 0.025, false);
            } else {
                std::thread::sleep(Duration::from_millis(25));
            }
        });
    }
}

// After creation the worker only holds a strong reference. No further messages
// are sent to the object; releasing the reference can occur on a Python GC thread.
struct DisplayHandle {
    _display: Retained<AnyObject>,
}
unsafe impl Send for DisplayHandle {}
unsafe impl Sync for DisplayHandle {}

/// Owns a 1x virtual display. Create on the main thread and close after moving windows back.
#[pyclass(module = "computer_use._native")]
pub(super) struct VirtualDisplay {
    #[pyo3(get)]
    id: u32,
    handle: Option<DisplayHandle>,
}

#[pymethods]
impl VirtualDisplay {
    #[new]
    fn new(py: Python<'_>, width: u32, height: u32) -> PyResult<Self> {
        if width == 0 || height == 0 {
            return Err(PyValueError::new_err("Display dimensions must be positive"));
        }
        MainThreadMarker::new()
            .ok_or_else(|| PyRuntimeError::new_err("Create virtual displays on the main thread"))?;
        let (previous, _) = desktop()?;
        // Include displays owned by other workers when avoiding a serial collision.
        let serial = loop {
            let candidate = unsafe { libc::arc4random() };
            if candidate != 0
                && previous
                    .iter()
                    .all(|&id| CGDisplaySerialNumber(id) != candidate)
            {
                break candidate;
            }
        };
        let (display, id) = autoreleasepool(|_| create(width, height, serial))?;
        if id == 0 || previous.contains(&id) {
            return Err(PyRuntimeError::new_err(format!(
                "CGVirtualDisplay returned an invalid or existing display ID: {id}"
            )));
        }
        let size = CGSize::new(width as f64, height as f64);
        wait_for_display(py, id, Some(size))?;
        Ok(Self {
            id,
            handle: Some(DisplayHandle { _display: display }),
        })
    }

    /// Release the display and wait for it to leave the online display list.
    fn close(&mut self, py: Python<'_>) -> PyResult<()> {
        if let Some(handle) = self.handle.take() {
            autoreleasepool(|_| drop(handle));
            wait_for_display(py, self.id, None)?;
        }
        Ok(())
    }
}
