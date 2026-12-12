from __future__ import annotations

import fcntl
import math
import os
import struct
import sys
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from io import BytesIO
from pathlib import Path
from time import monotonic, sleep
from weakref import WeakSet

from . import _native
from .accessibility import AX, optional
from .input import Target
from .menus import Menu
from .yabai import YabaiWindow

Bounds = tuple[float, float, float, float]


def _layout():
    return tuple(sorted((d["id"], d["bounds"], d["scale"]) for d in _native.displays()))


def _wait(read, accept, timeout, message):
    deadline = monotonic() + timeout
    while True:
        value = read()
        if accept(value):
            return value
        if monotonic() >= deadline:
            raise TimeoutError(f"{message}; last result: {value!r}")
        sleep(0.04)


@dataclass(frozen=True)
class Shot:
    """PNG with the capture geometry. Pass .png to display_image and the shot to input."""

    png: bytes = field(repr=False)
    bounds: Bounds
    _layout: tuple = field(repr=False)
    _source: Window | Display
    _original: Bounds = field(repr=False)
    _app: Application | None = field(repr=False, default=None)
    _windows: dict | None = field(repr=False, default=None, compare=False)

    @property
    def size(self):
        return struct.unpack_from(">II", self.png, 16)

    def crop(self, box, *, size=None):
        """Crop a pixel box (left, top, right, bottom); optionally resize the output."""
        from PIL import Image

        w, h = self.size
        left, top, right, bottom = box
        if not (0 <= left < right <= w and 0 <= top < bottom <= h):
            raise ValueError("crop outside captured image")
        x, y, width, height = self.bounds
        bounds = (
            x + left * width / w,
            y + top * height / h,
            (right - left) * width / w,
            (bottom - top) * height / h,
        )
        image = Image.open(BytesIO(self.png)).crop(box)
        if size is not None:
            image = image.resize(size)
        output = BytesIO()
        image.save(output, format="PNG")
        return replace(self, png=output.getvalue(), bounds=bounds)

    def _global(self, window, x, y):
        if isinstance(self._source, Window) and self._source != window:
            raise ValueError("screenshot belongs to a different window")
        if self._source._session is not window._session or (
            self._app and self._app != window.app
        ):
            raise ValueError("screenshot belongs to a different application or session")
        if self._layout != _layout() or self._source._current() != self._original:
            raise RuntimeError("capture geometry changed; take a fresh screenshot")
        if (
            self._windows is not None
            and self._windows.get((window.pid, window.id)) != window._current()
        ):
            raise RuntimeError("target changed since display capture")
        w, h = self.size
        if not (0 <= x < w and 0 <= y < h):
            raise ValueError("pixel outside captured image")
        left, top, width, height = self.bounds
        return left + (x + 0.5) * width / w, top + (y + 0.5) * height / h


@dataclass(frozen=True)
class Application:
    _session: Session = field(repr=False)
    pid: int
    name: str
    bundle_id: str | None
    bundle_path: str | None = field(repr=False)
    started: int = field(repr=False)
    frontmost: bool = field(compare=False)
    reused: bool | None = field(default=None, compare=False)

    @property
    def app(self):
        return self

    def _check(self):
        self._session._check()
        if _native.birth(self.pid) != self.started:
            raise ProcessLookupError(f"application instance {self.pid} exited")

    def _ax(self):
        self._check()
        return _native.ax_app(self.pid)

    @property
    def ax(self):
        return AX(self)

    @property
    def menu(self):
        return Menu(self)

    def windows(self, *, include_offscreen=False):
        self._check()
        return self._session.windows(pid=self.pid, include_offscreen=include_offscreen)

    def capture(self, display):
        self._check()
        if display._session is not self._session:
            raise ValueError("display belongs to another session")
        return display._capture(self)


@dataclass(frozen=True)
class Window:
    app: Application
    id: int
    title: str = field(compare=False)
    bounds: Bounds = field(compare=False)
    onscreen: bool = field(compare=False)
    layer: int = field(compare=False)

    @property
    def pid(self):
        return self.app.pid

    @property
    def _session(self):
        return self.app._session

    def _check(self, visible=False):
        self.app._check()
        for info in _native.windows(self.id):
            if info["pid"] == self.pid and info["id"] == self.id:
                if visible and not info["onscreen"]:
                    raise RuntimeError("window is offscreen or minimized")
                return info
        raise ReferenceError(f"window {self.id} is no longer available")

    def _current(self):
        return self._check(visible=True)["bounds"]

    def _focused(self):
        if _native.frontmost() != self.pid:
            return False
        focus = optional(self.app._ax(), "AXFocusedWindow")
        return focus is not None and focus.same(self._ax())

    def _ax_frame(self):
        root = self._ax()
        pos, size = root.get("AXPosition"), root.get("AXSize")
        if pos is None or size is None:
            return None
        return (*pos, *size)

    def _check_frame(self, bounds):
        # Stage Manager can report a small on-screen thumbnail for a full-sized
        # AX window. Its pixels cannot be used as local input or restoration points.
        try:
            frame = self._ax_frame()
        except (NotImplementedError, PermissionError, LookupError):
            return
        if frame is None:
            return
        if any(abs(a - b) > 1 for a, b in zip(frame, bounds, strict=True)):
            raise RuntimeError(
                "Quartz and AX window frames differ; check Stage Manager or wait for the window to settle"
            )

    def _settled(self, display=None):
        # Focus can arrive before Stage Manager finishes expanding the thumbnail.
        deadline = monotonic() + 3
        previous = None
        while True:
            current = self.refresh()
            bounds = current.bounds
            frame = self._ax_frame()
            if frame is None:
                raise RuntimeError("cannot verify the AX window frame")
            if (
                current.onscreen
                and (display is None or _inside(bounds, display))
                and all(abs(a - b) <= 1 for a, b in zip(frame, bounds, strict=True))
            ):
                if bounds == previous:
                    return current
                previous = bounds
            else:
                previous = None
            if monotonic() >= deadline:
                if display and not _inside(bounds, display):
                    raise TimeoutError(
                        f"window {self.id} stayed outside the virtual display at {bounds}; "
                        "check whether a tiling window manager controls it"
                    )
                raise TimeoutError(
                    f"window {self.id} did not settle: Quartz={bounds}, AX={frame}"
                )
            sleep(0.15)

    def refresh(self):
        info = self._check()
        info.pop("pid")
        return Window(self.app, **info)

    def _ax(self):
        self._check()
        current = _native.ax_window(self.pid, self.id)
        bound = self._session._refs.setdefault(self, current)
        if not current.same(bound):
            raise ReferenceError("AX window identity changed")
        return current

    @property
    def ax(self):
        return AX(self)

    @property
    def background(self):
        self._check()
        routes = self._session._background
        if self not in routes:
            routes[self] = Target(self, _native.Route(self.pid, self.id), False)
        return routes[self]

    def capture(self):
        bounds = self._current()
        layout = _layout()
        png = _native.capture(window_id=self.id, pid=self.pid)
        if bounds != self._current() or layout != _layout():
            raise RuntimeError("window moved during capture; take a fresh screenshot")
        return Shot(png, bounds, layout, self, bounds)

    def _point(self, x, y, shot):
        left, top, width, height = self._current()
        if shot is not None:
            gx, gy = shot._global(self, x, y)
            x, y = gx - left, gy - top
        if not (0 <= x < width and 0 <= y < height):
            raise ValueError("point outside target window")
        return (left + x, top + y), (x, y)

    def _set(self, name, value, *, check=None):
        root = self._ax()
        if not root.writable(name):
            raise NotImplementedError(f"{name} is read-only on window {self.id}")
        if check is not None:
            check()
        root.set(name, value)

    def move(self, x, y):
        if not all(map(math.isfinite, (x, y))):
            raise ValueError("invalid window position")
        self._set("AXPosition", (x, y))
        return self.refresh()

    def resize(self, width, height):
        if not all(math.isfinite(n) and n > 0 for n in (width, height)):
            raise ValueError("invalid window size")
        self._set("AXSize", (width, height))
        return self.refresh()

    def minimize(self):
        self._set("AXMinimized", True)
        return self.refresh()

    def restore(self):
        self._set("AXMinimized", False)
        return self.refresh()


@dataclass(frozen=True)
class Display:
    _session: Session = field(repr=False)
    id: int
    bounds: Bounds
    scale: float
    main: bool

    def _current(self):
        self._session._check()
        for display in _native.displays():
            if display["id"] == self.id:
                return display["bounds"]
        raise ReferenceError(f"display {self.id} is offline")

    def capture(self):
        return self._capture(None)

    def _capture(self, app):
        bounds = self._current()
        layout = _layout()
        windows = {
            (w["pid"], w["id"]): w["bounds"] for w in _native.windows() if w["onscreen"]
        }
        foreground = self._session._foreground
        png = _native.capture(
            display_id=self.id,
            pid=app.pid if app else 0,
            exclude_pid=foreground._route.panel_pid if foreground and not app else 0,
        )
        if bounds != self._current() or layout != _layout():
            raise RuntimeError("display layout changed during capture")
        return Shot(png, bounds, layout, self, bounds, app, windows)


def _inside(bounds, display):
    x, y, w, h = bounds
    left, top, width, height = display
    return left <= x and top <= y and x + w <= left + width and y + h <= top + height


@dataclass
class _Placement:
    original: Bounds
    yabai: YabaiWindow | None
    moving: bool = False
    last: Bounds | None = None


class VirtualDisplay(Display):
    def __init__(self, session, size):
        self._native = _native.VirtualDisplay(*size)
        self._placed = {}
        self._pending = None
        try:
            row = next(d for d in _native.displays() if d["id"] == self._native.id)
            super().__init__(session, **row)
        except BaseException:
            self._native.close()
            raise

    def __enter__(self):
        self._current()
        return self

    def __exit__(self, *args):
        self.close()

    def _current(self):
        if self._native is None:
            raise ReferenceError("virtual display was closed")
        return super()._current()

    def place(self, window, *, yabai_float=False):
        return self._place(window, None, yabai_float)

    def _place(self, window, check, yabai_float):
        if window._session is not self._session:
            raise ValueError("window belongs to another session")
        display = self._current()
        x, y, width, height = display
        original = window._current()
        window._check_frame(original)
        if optional(window._ax(), "AXFullScreen"):
            raise ValueError("leave full screen before moving this window")
        if window in self._placed:
            raise ValueError("window is already managed by this display")
        placement = _Placement(original, YabaiWindow(window) if yabai_float else None)

        def before_write():
            if check is not None:
                check()
            placement.moving = True

        try:
            self._pending = window, placement
            if placement.yabai:
                placement.yabai.detach(check)
            w, h = original[2:]
            if w > width or h > height - 40:
                window._set(
                    "AXSize", (min(w, width), min(h, height - 40)), check=before_write
                )
            window._set("AXPosition", (x, y + 36), check=before_write)
            if check is not None:
                result = window._settled(display)
            else:
                result = _wait(
                    window.refresh,
                    lambda v: _inside(v.bounds, display),
                    1,
                    "window did not fit on virtual display",
                )
            placement.last = result.bounds
            self._placed[window] = placement
            self._pending = None
        except BaseException:
            # On revoke, Session.close detaches the grant before restoring geometry.
            if self._pending and self._session.status == "active":
                self._pending = None
                self._restore(window, placement)
            raise
        return result

    def launch(self, path_or_bundle, *, timeout=5):
        before = {(w.pid, w.id) for w in self._session.windows(include_offscreen=True)}
        app = self._session.launch(path_or_bundle)
        deadline = monotonic() + timeout
        previous = None
        while monotonic() < deadline:
            new = [w for w in app.windows() if (w.pid, w.id) not in before]
            if len(new) > 1:
                raise RuntimeError(
                    f"multiple new windows; call place(window) explicitly: {new}"
                )
            if new:
                # The first Quartz bounds may still be an AppKit animation frame.
                w = new[0]
                geometry = w.id, w.bounds
                if previous == geometry:
                    return self.place(w)
                previous = geometry
            else:
                previous = None
            sleep(0.12)
        raise TimeoutError("no stable new window; select an existing one explicitly")

    def _restore(self, window, placement):
        if placement.last is not None and window._current() != placement.last:
            return
        if placement.moving:
            self._restore_frame(window, placement.original)
        if placement.yabai:
            placement.yabai.restore()

    def _restore_frame(self, window, original):
        x, y, w, h = original
        if window._current()[:2] != (x, y):
            window.move(x, y)
        if window._current()[2:] != (w, h):
            window.resize(w, h)
        _wait(
            window._current,
            lambda bounds: bounds == original,
            0.4,
            f"window {window.id} did not return to {original}",
        )

    def close(self):
        if self._native is None:
            return
        errors = []
        if self._pending:
            window, placement = self._pending
            self._placed[window] = placement
            self._pending = None
        for window, placement in reversed(self._placed.items()):
            try:
                self._restore(window, placement)
            except (ReferenceError, ProcessLookupError):
                continue
            except (RuntimeError, OSError, ValueError, LookupError, TypeError) as exc:
                errors.append(exc)
        try:
            self._native.close()
        finally:
            self._native = None
            self._placed.clear()
            self._session._virtual = None
        if errors:
            raise ExceptionGroup("could not restore windows", errors)


class Session:
    def __init__(self):
        _native.initialize()
        folder = Path.home() / "Library/Caches/local.wanger.PiPython"
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        self._lock = (folder / "desktop.lock").open("a")
        try:
            fcntl.flock(self._lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self._lock.close()
            raise RuntimeError(
                "desktop busy: another worker has an active session"
            ) from None
        self._pid = os.getpid()
        self._foreground = self._held = self._virtual = None
        self._refs = {}
        self._background = {}
        self.last_receipt = None
        self._observers = WeakSet()
        self._status = "active"

    @property
    def status(self):
        if self._foreground and self._foreground._route.revoked:
            return "revoked"
        if self._held and self._held._route.revoked:
            return "revoked"
        return self._status

    def _check(self):
        if (
            self._pid != os.getpid()
            or threading.current_thread() is not threading.main_thread()
        ):
            raise RuntimeError("desktop operations belong to the worker main thread")
        if self.status != "active":
            raise RuntimeError(f"desktop session is {self.status}")
        _native.check_session()

    def __enter__(self):
        self._check()
        return self

    def __exit__(self, *args):
        self.close()

    def capabilities(self, target=None):
        self._check()
        ax, post, screen, stamp = _native.permissions()
        result = {
            "ax": ax,
            "post": post,
            "screen": screen,
            "window_stamp": stamp,
            "virtual_display": _native.virtual_supported(),
        }
        if target is not None:
            try:
                target._ax().get("AXRole")
                result["target_ax"] = True
            except (LookupError, ReferenceError, OSError, RuntimeError) as exc:
                result.update(target_ax=False, reason=str(exc))
        return result

    def apps(self):
        self._check()
        return [Application(self, **info) for info in _native.apps()]

    def launch(self, path_or_bundle):
        apps = self.apps()
        # LaunchServices may not index an app outside Applications, even when
        # NSWorkspace already knows its running instance.
        matches = [a for a in apps if a.bundle_id and a.bundle_id == path_or_bundle]
        if len(matches) > 1:
            raise ValueError("multiple running instances; select a PID explicitly")
        if matches:
            return replace(matches[0], reused=True)
        before = {a.pid: a.started for a in apps}
        pid = _native.launch(str(path_or_bundle))
        info = _wait(
            lambda: next((a for a in _native.apps() if a["pid"] == pid), None),
            bool,
            3,
            "launched process not registered",
        )
        return Application(self, reused=before.get(pid) == info["started"], **info)

    def windows(self, *, pid=None, include_offscreen=False, all_layers=False):
        apps = {a.pid: a for a in self.apps()}
        result = []
        for info in _native.windows():
            owner = info.pop("pid")
            if owner not in apps or (pid is not None and owner != pid):
                continue
            if (not all_layers and info["layer"] != 0) or (
                not include_offscreen and not info["onscreen"]
            ):
                continue
            result.append(Window(apps[owner], **info))
        return result

    def displays(self):
        self._check()
        return [Display(self, **row) for row in _native.displays()]

    def virtual_display(self, size=(1280, 800)):
        self._check()
        if self._virtual:
            raise RuntimeError("close the current virtual display first")
        self._virtual = VirtualDisplay(self, size)
        return self._virtual

    def _check_request(self, window, timeout):
        self._check()
        if window._session is not self or self._foreground or self._held:
            raise RuntimeError(
                "select this session's window and release existing control first"
            )
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be finite and positive")
        window._ax()

    @contextmanager
    def _grant(self, window, timeout, return_to=None):
        self._check_request(window, timeout)
        panel = Path(sys.prefix) / "pi-control/release/pi-control"
        label = window.app.name or f"PID {window.pid}"
        back = (return_to.app.name or f"PID {return_to.pid}") if return_to else None
        route = _native.Route(window.pid, window.id, (panel, label, back))
        self._foreground = Target(window, route, True)
        try:
            route.wait(timeout)
            window._ax()
            route.check()
            yield self._foreground
        finally:
            if route.revoked:
                self.close()
            else:
                self._foreground = self._held = None
                route.close()

    @contextmanager
    def foreground(self, window, *, timeout=45):
        with self._grant(window, timeout) as control:
            _native.activate(window.pid, window.id, control._route.check)
            control.check()
            yield control

    def _work_window(self):
        pid = _native.frontmost()
        focus = optional(_native.ax_app(pid), "AXFocusedWindow")
        if focus is not None and focus.pid == pid:
            window_id = focus.window_id
            for window in self.windows(pid=pid):
                if window.id == window_id and window._ax().same(focus):
                    return window
        raise RuntimeError(
            "select a focused work window before preparing background control"
        )

    def prepare_background(
        self, window, *, size=(1440, 1080), timeout=45, yabai_float=False
    ):
        """Move a window under one foreground grant, then return its live virtual display.

        The original work window must belong to a different app. Use window.background
        after this returns. Close the display to move the window back.
        """
        self._check_request(window, timeout)
        home = self._work_window()
        if home.pid == window.pid:
            raise ValueError("switch to a different work application first")
        root = window._ax()
        if optional(root, "AXMinimized") or optional(root, "AXFullScreen"):
            raise ValueError("restore the target window and leave full screen first")
        if not root.writable("AXPosition"):
            raise ValueError("target window cannot be moved")
        display = self.virtual_display(size)
        try:
            if not home._focused():
                raise PermissionError("work window changed while attaching the display")
            with self._grant(window, timeout, home) as control:
                if not home._focused():
                    raise PermissionError(
                        "work window changed while awaiting confirmation"
                    )

                def check_switch():
                    if _native.frontmost() not in (window.pid, home.pid):
                        raise PermissionError("another application took focus")
                    control._route.check()

                try:
                    _native.activate(window.pid, window.id, check_switch)
                    control.check()
                    window._settled()
                    display._place(window, control.check, yabai_float)
                finally:
                    # Never raise the old window over a new user-selected app or document.
                    if not control._route.revoked and window._focused():
                        home._ax()
                        _native.activate(home.pid, home.id, check_switch)
                control._route.check()
                if not home._focused():
                    raise PermissionError("could not confirm the original work window")
            window._settled(display._current())
            window.background.check()
            return display
        except BaseException:
            display.close()
            raise

    def close(self):
        if self._lock.closed:
            return
        revoked = self.status == "revoked"
        errors = []
        for observer in tuple(self._observers):
            observer.close()
        targets = list(self._background.values())
        if self._foreground:
            targets.append(self._foreground)
        for target in targets:
            try:
                target._route.close()
            except (RuntimeError, OSError, ValueError) as exc:
                errors.append(exc)
        self._foreground = self._held = None
        self._background.clear()
        try:
            if self._virtual:
                self._virtual.close()
        except (RuntimeError, OSError, ValueError, ExceptionGroup) as exc:
            errors.append(exc)
        finally:
            self._refs.clear()
            self._lock.close()
            self._status = "revoked" if revoked else "closed"
        if errors:
            raise ExceptionGroup("desktop cleanup failed", errors)
