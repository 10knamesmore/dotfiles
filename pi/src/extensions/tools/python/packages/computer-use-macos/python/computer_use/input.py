"""Explicit foreground and window-routed Quartz events."""

from contextlib import ExitStack, contextmanager
from functools import wraps
from inspect import signature
from time import sleep

import regex

from . import _native
from .accessibility import Actions, optional, protected
from .menus import MenuActions
from .receipts import action

# Physical positions in the macOS ANSI layout. Text uses Unicode events instead.
_CODES = {
    "a": 0,
    "s": 1,
    "d": 2,
    "f": 3,
    "h": 4,
    "g": 5,
    "z": 6,
    "x": 7,
    "c": 8,
    "v": 9,
    "b": 11,
    "q": 12,
    "w": 13,
    "e": 14,
    "r": 15,
    "y": 16,
    "t": 17,
    "1": 18,
    "2": 19,
    "3": 20,
    "4": 21,
    "6": 22,
    "5": 23,
    "=": 24,
    "9": 25,
    "7": 26,
    "-": 27,
    "8": 28,
    "0": 29,
    "]": 30,
    "o": 31,
    "u": 32,
    "[": 33,
    "i": 34,
    "p": 35,
    "return": 36,
    "l": 37,
    "j": 38,
    "'": 39,
    "k": 40,
    ";": 41,
    "\\": 42,
    ",": 43,
    "/": 44,
    "n": 45,
    "m": 46,
    ".": 47,
    "tab": 48,
    "space": 49,
    "`": 50,
    "backspace": 51,
    "escape": 53,
    "cmd": 55,
    "shift": 56,
    "option": 58,
    "ctrl": 59,
    "home": 115,
    "pageup": 116,
    "delete": 117,
    "end": 119,
    "pagedown": 121,
    "left": 123,
    "right": 124,
    "down": 125,
    "up": 126,
}
_BUTTONS = {"left": 0, "right": 1, "middle": 2}


def _key(key):
    if isinstance(key, int) and 0 <= key <= 127:
        return key
    if isinstance(key, str) and key.lower() in _CODES:
        return _CODES[key.lower()]
    raise ValueError(f"unknown macOS virtual key: {key!r}")


class Target:
    def __init__(self, window, route, foreground):
        self.window = window
        self._route = route
        self.foreground = foreground
        self.ax = Actions(self)
        self.menu = MenuActions(self)
        self.input = Input(self)

    def check(self, *, keyboard=False, point=None):
        w = self.window
        current = w._check(visible=True)
        if point is not None:
            w._check_frame(current["bounds"])
        session = w.app._session
        display = session._virtual
        if display and w in display._placed:
            left, top, width, height = display._current()
            x, y, ww, wh = current["bounds"]
            if not (
                left <= x
                and top <= y
                and x + ww <= left + width
                and y + wh <= top + height
            ):
                raise RuntimeError(
                    "window left the virtual display; inspect its new location"
                )
        if (self if self.foreground else None) is not session._foreground:
            raise PermissionError("foreground scope changed")
        if session._held is not None and session._held is not self:
            raise RuntimeError("release the previous target's held inputs first")
        if (_native.frontmost() == w.pid) != self.foreground:
            raise PermissionError(
                "frontmost application changed; inspect focus before continuing"
            )
        field = None
        if keyboard or self.foreground:
            app = w.app._ax()
            focus = optional(app, "AXFocusedWindow")
            if focus is None or focus.pid != w.pid or focus.window_id != w.id:
                raise PermissionError("target is not the application's focused window")
            if keyboard:
                field = optional(app, "AXFocusedUIElement")
                if (
                    field is None
                    or field.pid != w.pid
                    or field.window_id != w.id
                    or protected(field)
                ):
                    raise PermissionError(
                        "keyboard recipient is unknown, changed or protected"
                    )
                if optional(field, "AXMarkedText"):
                    raise PermissionError("the input method has an active composition")
            if point is not None and self.foreground:
                hit = _native.ax_at(*point)
                if hit.pid != w.pid or hit.window_id != w.id:
                    raise PermissionError(
                        "foreground point is covered or outside the target"
                    )
        self._route.check()
        return field if keyboard else current["bounds"]


def _input(method):
    @wraps(method)
    def run(self, *args, **kwargs):
        with action(self._target, f"input.{method.__name__}") as record:
            method(self, record, *args, **kwargs)
        return record.receipt

    params = signature(method)
    run.__signature__ = params.replace(
        parameters=[p for p in params.parameters.values() if p.name != "record"]
    )
    return run


class Input:
    def __init__(self, target):
        self._target = target
        self._down = set()

    def _record(self, key, down):
        if down:
            self._down.add(key)
        else:
            self._down.remove(key)
        self._target.window.app._session._held = self._target if self._down else None

    def _release(self, record=None):
        try:
            release = self._target._route.release
            if record is not None and self._down:
                record.post("release", release)
            else:
                release()
        finally:
            self._down.clear()
            session = self._target.window.app._session
            if session._held is self._target:
                session._held = None

    @_input
    def release(self, record):
        self._release(record)

    def _key_event(self, record, code, down, field=None):
        if down:
            current = self._target.check(keyboard=True)
            if field is not None and not current.same(field):
                raise PermissionError("keyboard recipient changed")
        name = "down" if down else "up"
        record.post(f"key.{name}:{code}", self._target._route.key, code, down)
        self._record(code, down)

    @_input
    def key_down(self, record, key):
        self._key_event(record, _key(key), True)

    @_input
    def key_up(self, record, key):
        self._key_event(record, _key(key), False)

    @contextmanager
    def hold(self, *keys):
        with ExitStack() as stack:
            for key in keys:
                if _key(key) not in self._down:
                    self.key_down(key)
                    stack.callback(self.key_up, key)
            yield self

    @_input
    def press(self, record, key, *, modifiers=()):
        code = _key(key)
        mods = [_key(m) for m in modifiers]
        if code in self._down or code in mods:
            raise ValueError("key is already held or included in modifiers")
        field = self._target.check(keyboard=True)
        with ExitStack() as stack:
            for k in (*mods, code):
                if k not in self._down:
                    self._key_event(record, k, True, field)
                    stack.callback(self._key_event, record, k, False)

    @_input
    def type_text(self, record, text):
        """Keep composed characters intact; stop if the receiving control changes."""
        clusters = regex.findall(r"\X", text)
        if not clusters or any(len(c.encode("utf-16-le")) > 40 for c in clusters):
            raise ValueError(
                "send nonempty text with at most 20 UTF-16 units per grapheme"
            )
        original = None
        for cluster in clusters:
            field = self._target.check(keyboard=True)
            if original is not None and not field.same(original):
                raise PermissionError("text recipient changed")
            original = field
            record.post("grapheme", self._target._route.text, cluster)

    def _mouse(self, record, x, y, action, button, relative_to, clicks=1, delta=(0, 0)):
        if button not in _BUTTONS:
            raise ValueError("use left, right or middle")
        window = self._target.window
        point, local = window._point(x, y, relative_to)
        bounds = self._target.check(point=point)
        if point != (bounds[0] + local[0], bounds[1] + local[1]):
            raise RuntimeError("window moved before input")
        record.post(
            f"mouse.{action}",
            self._target._route.mouse,
            point,
            local,
            action,
            _BUTTONS[button],
            clicks,
            delta,
        )
        if action in ("down", "up"):
            self._record(button, action == "down")

    @_input
    def move(self, record, x, y, *, relative_to=None):
        self._mouse(record, x, y, "move", "left", relative_to, clicks=0)

    @_input
    def button_down(self, record, x, y, *, button="left", relative_to=None):
        self._mouse(record, x, y, "down", button, relative_to)

    @_input
    def button_up(self, record, x, y, *, button="left", relative_to=None):
        try:
            self._mouse(record, x, y, "up", button, relative_to)
        except BaseException:
            self._release()
            raise

    @_input
    def click(self, record, x, y, *, button="left", count=1, relative_to=None):
        if count not in (1, 2, 3):
            raise ValueError("click count must be 1, 2 or 3")
        for i in range(1, count + 1):
            self._mouse(record, x, y, "down", button, relative_to, clicks=i)
            try:
                self._mouse(record, x, y, "up", button, relative_to, clicks=i)
            except BaseException:
                self._release()
                raise

    @_input
    def scroll(self, record, x, y, *, dy, dx=0, relative_to=None):
        self._mouse(record, x, y, "scroll", "left", relative_to, delta=(dx, dy))

    @_input
    def drag(self, record, start, end, *, steps=12, duration=0.3, relative_to=None):
        if type(steps) is not int or not 1 <= steps <= 500 or not 0 <= duration <= 30:
            raise ValueError("drag requires 1–500 steps over 0–30 seconds")
        self._target.window._point(*end, relative_to)
        self._mouse(record, *start, "down", "left", relative_to)
        try:
            for step in range(1, steps + 1):
                sleep(duration / steps)
                x, y = (
                    a + (b - a) * step / steps for a, b in zip(start, end, strict=True)
                )
                self._mouse(record, x, y, "move", "left", relative_to, clicks=0)
            self._mouse(record, *end, "up", "left", relative_to)
        except BaseException:
            self._release()
            raise
