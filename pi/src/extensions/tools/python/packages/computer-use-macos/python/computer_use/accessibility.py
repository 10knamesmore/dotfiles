"""Window-scoped Accessibility queries and explicit mutations."""

from __future__ import annotations

import math
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path
from time import monotonic, sleep
from typing import TYPE_CHECKING

from . import _native
from .receipts import action
from .values import edit_selection, set_number

if TYPE_CHECKING:
    from .desktop import Application, Window


def optional(element, name):
    try:
        return element.get(name)
    except NotImplementedError:
        return None


def protected(element):
    return (
        element.get("AXRole") == "AXSecureTextField"
        or optional(element, "AXSubrole") == "AXSecureTextField"
        or bool(optional(element, "AXProtectedContent"))
    )


@dataclass(frozen=True)
class Element:
    """A retained reference. Read fresh values after actions or layout changes."""

    _owner: Application | Window
    _ref: _native.AxElement

    def _wrap(self, value):
        if isinstance(value, _native.AxElement):
            return Element(self._owner, value)
        if isinstance(value, list):
            return [self._wrap(item) for item in value]
        return value

    def get(self, name):
        self._owner._check()
        return self._wrap(self._ref.get(name))

    def attributes(self):
        self._owner._check()
        return self._ref.attributes

    def actions(self):
        self._owner._check()
        return self._ref.actions

    def writable(self, name):
        self._owner._check()
        return self._ref.writable(name)

    def children(self):
        self._owner._check()
        return self._wrap(optional(self._ref, "AXChildren") or [])

    def value(self):
        return self.get("AXValue")

    def same(self, other):
        return (
            isinstance(other, Element)
            and self._owner.app == other._owner.app
            and self._ref.same(other._ref)
        )

    def __repr__(self):
        return f"<Element of {self._owner!r}>"


class Observer:
    """A subscription starts immediately, including before a subsequent action."""

    def __init__(self, element, names):
        if not names or not all(isinstance(n, str) and n for n in names):
            raise ValueError("provide one or more AX notification names")
        element._owner._check()
        self._session = element._owner._session
        self._native = _native.AxObserver(element._ref, list(dict.fromkeys(names)))
        self._session._observers.add(self)

    @property
    def supported(self):
        return tuple(self._native.supported)

    def wait(self, timeout=3):
        self._session._check()
        return self._native.wait(timeout)

    def close(self):
        self._native.close()
        self._session._observers.discard(self)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


_NOTIFICATIONS = {
    "AXValue": "AXValueChanged",
    "AXSelectedText": "AXSelectedTextChanged",
    "AXSelectedTextRange": "AXSelectedTextChanged",
    "AXPosition": "AXMoved",
    "AXSize": "AXResized",
    "AXTitle": "AXTitleChanged",
    "AXFocusedWindow": "AXFocusedWindowChanged",
    "AXFocusedUIElement": "AXFocusedUIElementChanged",
}


def _changed(read, before, observer, timeout, interval, name):
    if (
        not math.isfinite(timeout)
        or timeout < 0
        or not math.isfinite(interval)
        or interval <= 0
    ):
        raise ValueError("use a finite, nonnegative timeout and positive interval")
    deadline = monotonic() + timeout
    while True:
        value = read()
        if not (before.same(value) if isinstance(before, Element) else value == before):
            return value
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise TimeoutError(f"{name} did not change")
        # Successful registration does not guarantee the app will notify.
        if observer is not None and observer.supported:
            observer.wait(min(remaining, max(interval, 0.25)))
        else:
            sleep(min(remaining, interval))


class AX:
    def __init__(self, owner: Application | Window):
        self._owner = owner

    @property
    def root(self):
        return Element(self._owner, self._owner._ax())

    def focused(self):
        self._owner._check()
        app = self._owner.app
        ref = optional(app._ax(), "AXFocusedUIElement")
        if ref is None or ref.pid != app.pid:
            return None
        if self._owner is not app and ref.window_id != self._owner.id:
            return None
        return Element(self._owner, ref)

    def _walk(self, depth=8, limit=300, timeout=3):
        deadline = monotonic() + timeout
        remaining = limit
        stack = [(0, self.root._ref)]
        while stack and remaining > 0:
            if monotonic() >= deadline:
                raise TimeoutError(
                    "AX traversal timed out; narrow the search or increase timeout"
                )
            level, ref = stack.pop()
            remaining -= 1
            yield level, ref
            if level < depth and remaining:
                children = optional(ref, "AXChildren") or []
                stack.extend(
                    (level + 1, child) for child in reversed(children[:remaining])
                )

    def tree(self, *, depth=8, limit=300, timeout=3):
        """Return a bounded preorder snapshot; depth 0 is the window or app."""
        rows = []
        for level, ref in self._walk(depth, limit, timeout):
            rows.append(
                {
                    "depth": level,
                    "role": ref.get("AXRole"),
                    "title": str(optional(ref, "AXTitle") or "")[:250],
                    "description": str(optional(ref, "AXDescription") or "")[:250],
                    "element": Element(self._owner, ref),
                }
            )
        return rows

    def find(
        self, *, role=None, title=None, description=None, depth=8, limit=300, timeout=3
    ):
        """Return all exact matches in the traversal budget."""
        filters = (("AXRole", role), ("AXTitle", title), ("AXDescription", description))
        return [
            Element(self._owner, ref)
            for _, ref in self._walk(depth, limit, timeout)
            if all(
                expected is None or optional(ref, key) == expected
                for key, expected in filters
            )
        ]

    def element_at(self, x, y, *, relative_to=None):
        """Search only this window's descendants, even when another window covers it."""
        if self._owner is self._owner.app:
            raise ValueError("select a window for local hit testing")
        (gx, gy), _ = self._owner._point(x, y, relative_to)
        best = None
        for level, ref in self._walk():
            pos, size = optional(ref, "AXPosition"), optional(ref, "AXSize")
            if not pos or not size:
                continue
            if (
                pos[0] <= gx < pos[0] + size[0]
                and pos[1] <= gy < pos[1] + size[1]
                and (best is None or level > best[0])
            ):
                best = level, ref
        return Element(self._owner, best[1]) if best else None

    def watch(self, *notifications, element=None):
        if element is None:
            element = self.root
        if element._owner != self._owner:
            raise ValueError("select an element from this tree")
        return Observer(element, notifications)

    def _subscribe(self, *names, element=None):
        try:
            return self.watch(*names, element=element)
        except NotImplementedError:
            return nullcontext()

    def wait_focus(self, previous, *, timeout=3, interval=0.1):
        """Wait for a different focused control, including loss of window focus."""
        if previous is not None and previous._owner != self._owner:
            raise ValueError("pass the previous focused() result for this tree")
        with self._owner.app.ax._subscribe(
            "AXFocusedUIElementChanged", "AXFocusedWindowChanged"
        ) as observer:
            return _changed(
                self.focused, previous, observer, timeout, interval, "focus"
            )

    def observe(self, element, name, *, timeout=3, interval=0.1):
        """Wait for a scalar or single AX reference to change, then return its new value."""
        if element._owner != self._owner:
            raise ValueError("select an element from this tree")
        before = element.get(name)
        if isinstance(before, (list, dict)):
            raise TypeError("observe expects a scalar or a single AX element")
        notification = _NOTIFICATIONS.get(name)
        subscription = (
            self._subscribe(notification, element=element)
            if notification
            else nullcontext()
        )
        with subscription as observer:
            return _changed(
                lambda: element.get(name), before, observer, timeout, interval, name
            )


class Actions:
    def __init__(self, target):
        self._target = target

    def _verify(self, element):
        window = self._target.window
        ref = element._ref
        if (
            element._owner.app != window.app
            or ref.pid != window.pid
            or ref.window_id != window.id
        ):
            raise ValueError(
                "element belongs to another window or no longer has a window"
            )
        if protected(ref):
            raise PermissionError("protected AX element")
        self._target.check()
        return ref

    def perform(self, element, name):
        with action(self._target, "ax.perform") as record:
            if name == "AXRaise" and not self._target.foreground:
                raise PermissionError("AXRaise requires foreground control")
            if name not in element.actions():
                raise NotImplementedError(f"element does not support {name}")
            record.dispatch(name, self._verify(element).perform, name)
        return record.receipt

    def set(self, element, attribute, value):
        with action(self._target, "ax.set") as record:
            if (
                attribute in {"AXFrontmost", "AXMain", "AXFocusedWindow"}
                and not self._target.foreground
            ):
                raise PermissionError(f"{attribute} requires foreground control")
            if not element.writable(attribute):
                raise ValueError(f"{attribute} is read-only")
            record.dispatch(attribute, self._verify(element).set, attribute, value)
        return record.receipt

    def select(self, element, start, end):
        """Select a half-open range of Python string indices in the focused control."""
        return edit_selection(self, element, "select", indices=(start, end))

    def select_all(self, element):
        return edit_selection(self, element, "select_all")

    def replace_selection(self, element, text, *, expected=None):
        """Optionally guard against an unexpected selection before editing."""
        return edit_selection(
            self, element, "replace_selection", text=text, expected=expected
        )

    def set_number(self, element, value, *, tolerance=0, max_steps=100, method="auto"):
        return set_number(self, element, value, tolerance, max_steps, method)

    def enable_electron(self, *, timeout=4):
        """Opt in for this Electron process; confirm content in the selected window."""
        target = self._target
        window = target.window
        with action(target, "ax.enable_electron") as record:
            if not math.isfinite(timeout) or timeout <= 0:
                raise ValueError("use a finite positive timeout")
            path = window.app.bundle_path
            if (
                not path
                or not (
                    Path(path) / "Contents/Frameworks/Electron Framework.framework"
                ).is_dir()
            ):
                raise ValueError("the selected application does not bundle Electron")
            target.check()
            root = window.app._ax()
            deadline = monotonic() + timeout

            def ready():
                for _, ref in window.ax._walk(
                    depth=16, limit=150, timeout=deadline - monotonic()
                ):
                    if ref.get("AXRole") == "AXWebArea" and optional(ref, "AXChildren"):
                        return True
                return False

            if not ready():
                target.check()
                record.dispatch(
                    "AXManualAccessibility", root.set, "AXManualAccessibility", True
                )
                while monotonic() < deadline:
                    target.check()
                    if ready():
                        break
                    sleep(max(0, min(0.1, deadline - monotonic())))
                else:
                    raise TimeoutError(
                        "Electron has not exposed content in this window"
                    )
            record.confirm()
        return record.receipt
