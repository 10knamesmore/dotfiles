//! A route owns its synthetic downs. A release never depends on Python or the GIL.

use pi_access::started as birth;
use std::{cell::Cell, sync::OnceLock};

use objc2_core_foundation::{CFRetained, CGPoint};
use objc2_core_graphics::{
    CGEvent, CGEventField, CGEventFlags as Flags, CGEventSource, CGEventSourceStateID,
    CGEventTapLocation, CGEventType as Kind, CGMouseButton, CGPreflightPostEventAccess,
    CGScrollEventUnit,
};
use pyo3::{
    PyResult,
    exceptions::{PyPermissionError, PyRuntimeError, PyValueError},
};

type WindowStamp = unsafe extern "C" fn(*const CGEvent, f64, f64);

pub fn window_stamp() -> Option<WindowStamp> {
    static FN: OnceLock<Option<WindowStamp>> = OnceLock::new();
    *FN.get_or_init(|| unsafe {
        let ptr = libc::dlsym(libc::RTLD_DEFAULT, c"CGEventSetWindowLocation".as_ptr());
        (!ptr.is_null()).then(|| std::mem::transmute::<*mut libc::c_void, WindowStamp>(ptr))
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Down {
    Key(u16),
    Button(u32),
}

impl Down {
    fn flags(self) -> Flags {
        match self {
            Self::Key(55 | 54) => Flags::MaskCommand,
            Self::Key(56 | 60) => Flags::MaskShift,
            Self::Key(58 | 61) => Flags::MaskAlternate,
            Self::Key(59 | 62) => Flags::MaskControl,
            _ => Flags::empty(),
        }
    }
}

#[derive(Clone, Copy, Default)]
pub struct Point {
    pub global: (f64, f64),
    pub local: (f64, f64),
}

pub struct Input {
    pid: i32,
    started: u64,
    window: u32,
    foreground: bool,
    held: Vec<Down>,
    point: Point,
    clicks: i64,
    pub posted: Cell<u64>,
}

fn event(value: Option<CFRetained<CGEvent>>) -> PyResult<CFRetained<CGEvent>> {
    value.ok_or_else(|| PyRuntimeError::new_err("CoreGraphics could not allocate an event"))
}

impl Input {
    pub fn new(pid: i32, window: u32, foreground: bool) -> PyResult<Self> {
        let started = birth(pid).ok_or_else(|| PyRuntimeError::new_err("target exited"))?;
        Ok(Self {
            pid,
            started,
            window,
            foreground,
            held: vec![],
            point: Point::default(),
            clicks: 1,
            posted: Cell::new(0),
        })
    }

    pub fn check(&self) -> PyResult<()> {
        if birth(self.pid) != Some(self.started) {
            return Err(PyRuntimeError::new_err("target process changed"));
        }
        Ok(())
    }

    fn post(&self, e: &CGEvent, flags: Flags, releasing: bool) -> PyResult<()> {
        if !releasing {
            crate::check_session()?;
            if !CGPreflightPostEventAccess() {
                return Err(PyPermissionError::new_err(
                    "event posting unavailable; open PiPython Setup",
                ));
            }
            let hardware = CGEventSource::flags_state(CGEventSourceStateID::HIDSystemState);
            if hardware.intersects(
                Flags::MaskCommand | Flags::MaskShift | Flags::MaskAlternate | Flags::MaskControl,
            ) {
                return Err(PyRuntimeError::new_err("a physical modifier is down"));
            }
        }
        CGEvent::set_flags(Some(e), flags);
        if self.foreground {
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(e));
        } else {
            self.check()?;
            CGEvent::post_to_pid(self.pid, Some(e));
        }
        self.posted.set(self.posted.get() + 1);
        Ok(())
    }

    fn flags(&self, releasing: Option<Down>) -> Flags {
        self.held
            .iter()
            .filter(|d| Some(**d) != releasing)
            .fold(Flags::empty(), |flags, d| flags | d.flags())
    }

    fn transition(&mut self, down: Down, press: bool) -> PyResult<()> {
        let index = self.held.iter().position(|d| *d == down);
        if index.is_some() == press {
            return Err(PyValueError::new_err("duplicate down or unowned up"));
        }
        let flags = if press {
            self.flags(None) | down.flags()
        } else {
            self.flags(Some(down))
        };
        match down {
            Down::Key(code) => {
                let e = event(CGEvent::new_keyboard_event(None, code, press))?;
                self.post(&e, flags, !press)?;
            }
            Down::Button(b) => {
                let kind = match (b, press) {
                    (0, true) => Kind::LeftMouseDown,
                    (0, false) => Kind::LeftMouseUp,
                    (1, true) => Kind::RightMouseDown,
                    (1, false) => Kind::RightMouseUp,
                    (_, true) => Kind::OtherMouseDown,
                    (_, false) => Kind::OtherMouseUp,
                };
                self.pointer(kind, b, None, !press)?;
            }
        }
        if let Some(i) = index {
            self.held.remove(i);
        } else {
            self.held.push(down);
        }
        Ok(())
    }

    pub fn key(&mut self, code: u16, press: bool) -> PyResult<()> {
        self.transition(Down::Key(code), press)
    }

    pub fn held(&self) -> bool {
        !self.held.is_empty()
    }

    pub fn text(&self, text: &str) -> PyResult<()> {
        let units: Vec<u16> = text.encode_utf16().collect();
        if units.len() > 20 || units.is_empty() || !self.held.is_empty() {
            return Err(PyValueError::new_err(
                "send 1–20 UTF-16 units with no held inputs",
            ));
        }
        let down = event(CGEvent::new_keyboard_event(None, 0, true))?;
        let up = event(CGEvent::new_keyboard_event(None, 0, false))?;
        for e in [&down, &up] {
            unsafe {
                CGEvent::keyboard_set_unicode_string(Some(e), units.len() as _, units.as_ptr())
            };
        }
        self.post(&down, Flags::empty(), false)?;
        self.post(&up, Flags::empty(), true)
    }

    fn pointer(
        &self,
        kind: Kind,
        button: u32,
        scroll: Option<(i32, i32)>,
        release: bool,
    ) -> PyResult<()> {
        let (x, y) = self.point.global;
        let location = CGPoint::new(x, y);
        let e = if let Some((dx, dy)) = scroll {
            let e = event(CGEvent::new_scroll_wheel_event2(
                None,
                CGScrollEventUnit::Pixel,
                2,
                dy,
                dx,
                0,
            ))?;
            CGEvent::set_location(Some(&e), location);
            e
        } else {
            let e = event(CGEvent::new_mouse_event(
                None,
                kind,
                location,
                CGMouseButton(button),
            ))?;
            CGEvent::set_integer_value_field(
                Some(&e),
                CGEventField::MouseEventClickState,
                self.clicks,
            );
            e
        };
        if !self.foreground {
            let stamp = window_stamp()
                .ok_or_else(|| PyRuntimeError::new_err("CGEventSetWindowLocation unavailable"))?;
            // NSEvent window number and both Quartz window-under-pointer fields.
            for field in [51, 91, 92] {
                CGEvent::set_integer_value_field(Some(&e), CGEventField(field), self.window.into());
            }
            unsafe { stamp(&*e, self.point.local.0, self.point.local.1) };
        }
        self.post(&e, self.flags(None), release)
    }

    pub fn mouse(
        &mut self,
        point: Point,
        action: &str,
        button: u32,
        clicks: i64,
        delta: (i32, i32),
    ) -> PyResult<()> {
        self.point = point;
        self.clicks = clicks;
        match action {
            "down" | "up" => self.transition(Down::Button(button), action == "down"),
            "scroll" => self.pointer(Kind::ScrollWheel, 0, Some(delta), false),
            "move" => {
                let (kind, b) = match self
                    .held
                    .iter()
                    .rev()
                    .find(|d| matches!(d, Down::Button(_)))
                {
                    Some(Down::Button(0)) => (Kind::LeftMouseDragged, 0),
                    Some(Down::Button(1)) => (Kind::RightMouseDragged, 1),
                    Some(Down::Button(b)) => (Kind::OtherMouseDragged, *b),
                    _ => (Kind::MouseMoved, 0),
                };
                self.pointer(kind, b, None, false)
            }
            _ => Err(PyValueError::new_err("unknown mouse action")),
        }
    }

    pub fn release(&mut self) -> PyResult<()> {
        let mut error = None;
        while let Some(&down) = self.held.last() {
            if let Err(e) = self.transition(down, false) {
                self.held.pop();
                error = Some(e);
            }
        }
        error.map_or(Ok(()), Err)
    }
}
