"""Inspect an application's AX menu bar and invoke a retained command explicitly."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from time import monotonic
from typing import TYPE_CHECKING

from .accessibility import optional
from .receipts import action

if TYPE_CHECKING:
    from . import _native
    from .desktop import Application
    from .input import Target


# AXMenuItemModifiers uses bit 3 for *no* Command. The other bits are positive.
_MODIFIERS = {"cmd": 8, "shift": 1, "option": 2, "ctrl": 4}
_ALIASES = {"command": "cmd", "alt": "option", "control": "ctrl"}
_SYMBOLS = str.maketrans({"⌘": "cmd+", "⇧": "shift+", "⌥": "option+", "⌃": "ctrl+"})
_CHARACTERS = {
    "\x03": "enter",
    "\x08": "backspace",
    "\t": "tab",
    "\r": "return",
    "\x1b": "escape",
    " ": "space",
    "\x7f": "backspace",
    "\uf700": "up",
    "\uf701": "down",
    "\uf702": "left",
    "\uf703": "right",
    "\uf728": "delete",
    "\uf729": "home",
    "\uf72b": "end",
    "\uf72c": "pageup",
    "\uf72d": "pagedown",
    **{chr(0xF704 + i): f"f{i + 1}" for i in range(35)},
}
# AXMenuItemCmdGlyph uses the Menu Manager glyph IDs from HIToolbox/Menus.h.
_GLYPHS = {
    0x02: "tab",
    0x04: "enter",
    0x09: "space",
    0x0B: "return",
    0x17: "backspace",
    0x1B: "escape",
    0x62: "pageup",
    0x64: "left",
    0x65: "right",
    0x68: "up",
    0x6A: "down",
    0x6B: "pagedown",
    **{0x6F + i: f"f{i + 1}" for i in range(12)},
}


def _chord(key: str, modifiers: int) -> str:
    names = [name for name, bit in _MODIFIERS.items() if modifiers & bit]
    return "+".join([*names, _CHARACTERS.get(key, key.lower())])


def _parse_shortcut(shortcut: str | tuple[str, ...] | list[str]) -> str:
    if not isinstance(shortcut, str):
        shortcut = "+".join(shortcut)
    key = shortcut.translate(_SYMBOLS).lower()
    modifiers = 0
    while "+" in key and key != "+":
        name, _, key = key.partition("+")
        name = _ALIASES.get(name, name)
        if name not in _MODIFIERS:
            raise ValueError(f"unknown menu shortcut modifier: {name!r}")
        modifiers |= _MODIFIERS[name]
    if not key:
        raise ValueError("menu shortcut requires a key")
    return _chord(key, modifiers)


def _shortcut(ref) -> str | None:
    modifiers = optional(ref, "AXMenuItemCmdModifiers")
    if type(modifiers) is not int or not 0 <= modifiers <= 15:
        return None
    key = optional(ref, "AXMenuItemCmdChar")
    if not key:
        # Keep key codes distinct from characters on non-ANSI keyboard layouts.
        glyph = optional(ref, "AXMenuItemCmdGlyph")
        if glyph:
            key = _GLYPHS.get(glyph, f"glyph:{glyph}")
        else:
            code = optional(ref, "AXMenuItemCmdVirtualKey")
            if code is None:
                return None
            key = f"vk:{code}"
    return _chord(key, modifiers ^ _MODIFIERS["cmd"])


def _children(ref):
    return optional(ref, "AXChildren") or []


@dataclass(frozen=True)
class _Node:
    ref: _native.AxElement
    role: str
    name: str | None

    @classmethod
    def read(cls, ref, pid):
        if ref.pid != pid:
            return None
        role = ref.get("AXRole")
        if role in ("AXMenuBar", "AXMenu"):
            return cls(ref, role, None)
        if role in ("AXMenuBarItem", "AXMenuItem"):
            try:
                name = optional(ref, "AXTitle")
            except RuntimeError:
                # Preview advertises AXTitle on a disabled leaf but returns
                # kAXErrorFailure for it. Only skip an uninvokable leaf.
                if optional(ref, "AXEnabled") is False and not _children(ref):
                    return None
                raise
            if isinstance(name, str) and name:
                return cls(ref, role, name)
        return None


@dataclass(frozen=True)
class MenuItem:
    """Snapshot of a named item. Unknown enablement is None and blocks invocation."""

    path: tuple[str, ...]
    role: str
    enabled: bool | None
    shortcut: str | None
    mark: str | None
    has_submenu: bool
    identifier: str | None
    _app: Application = field(repr=False)
    _chain: tuple[_Node, ...] = field(repr=False)

    @property
    def name(self) -> str:
        return self.path[-1]

    @classmethod
    def _read(cls, app, chain, children, shortcut):
        node = chain[-1]
        ref = node.ref
        enabled = optional(ref, "AXEnabled")
        return cls(
            path=tuple(part.name for part in chain if part.name),
            role=node.role,
            enabled=enabled if isinstance(enabled, bool) else None,
            shortcut=shortcut,
            mark=optional(ref, "AXMenuItemMarkChar"),
            has_submenu=bool(children),
            identifier=optional(ref, "AXIdentifier"),
            _app=app,
            _chain=chain,
        )

    def _verify(self):
        if self.role != "AXMenuItem" or self.has_submenu:
            raise ValueError("select a menu command, not a menu or submenu")
        if self.enabled is not True:
            raise PermissionError("menu command was not enabled when inspected")

        # A detached item can still answer AX queries. Check each edge from the
        # live bar, including the untitled AXMenu containers omitted from path.
        bar = optional(self._app._ax(), "AXMenuBar")
        candidates = [bar] if bar is not None else []
        for node in self._chain:
            ref = node.ref
            if not any(ref.same(other) for other in candidates) or (
                _Node.read(ref, self._app.pid) != node
            ):
                raise ReferenceError("menu path changed; inspect the menu again")
            candidates = _children(ref)
        if self._read(self._app, self._chain, candidates, _shortcut(ref)) != self:
            raise ReferenceError("menu command changed; inspect the menu again")
        if "AXPress" not in ref.actions:
            raise NotImplementedError("menu command does not support AXPress")
        return ref


class Menu:
    def __init__(self, app: Application):
        self._app = app

    def items(self, *, depth=8, limit=2000, timeout=5) -> list[MenuItem]:
        """Read named items in menu order without opening menus.

        Depth counts titles from the menu bar. The node limit also counts AXMenu
        containers and separators. Timeout is in seconds and raises TimeoutError.
        """
        return self.find(depth=depth, limit=limit, timeout=timeout)

    def find(
        self,
        name: str | None = None,
        *,
        path: tuple[str, ...] | list[str] | str | None = None,
        shortcut: str | tuple[str, ...] | list[str] | None = None,
        depth=8,
        limit=2000,
        timeout=5,
    ) -> list[MenuItem]:
        """Return all matches within the traversal budget, including disabled items.

        Match exact titles, a full path like ("Edit", "Copy") or "Edit > Copy",
        and/or a shortcut like "cmd+c", ("cmd", "c") or "⌘C". Modifier order
        is immaterial. Unknown glyphs and virtual keys use "glyph:N" and "vk:N".
        """
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("menu timeout must be finite and positive")
        if (
            not isinstance(depth, int)
            or not isinstance(limit, int)
            or min(depth, limit) < 0
        ):
            raise ValueError("menu depth and limit must be nonnegative integers")
        if isinstance(path, str):
            path = tuple(part.strip() for part in path.split(">"))
        elif path is not None:
            path = tuple(path)
        if shortcut is not None:
            shortcut = _parse_shortcut(shortcut)

        deadline = monotonic() + timeout

        def check_time():
            if monotonic() >= deadline:
                raise TimeoutError(
                    "menu traversal timed out; narrow the path or increase timeout"
                )

        app = self._app
        bar = optional(app._ax(), "AXMenuBar")
        check_time()
        if bar is None or not depth or not limit:
            return []
        root = _Node.read(bar, app.pid)
        if root is None or root.role != "AXMenuBar":
            raise ReferenceError("application returned an invalid menu bar")

        matches = []
        stack = [(iter(_children(bar)), (root,), ())]
        while stack and limit:
            check_time()
            siblings, chain, prefix = stack[-1]
            ref = next(siblings, None)
            if ref is None:
                stack.pop()
                continue
            limit -= 1
            if any(ref.same(ancestor.ref) for ancestor in chain):
                continue
            node = _Node.read(ref, app.pid)
            if node is None or node.role == "AXMenuBar":
                continue
            chain += (node,)
            if node.name:
                prefix += (node.name,)
                if path is not None and prefix != path[: len(prefix)]:
                    continue
            children = _children(ref)
            if children and len(prefix) < depth and prefix != path:
                stack.append((iter(children), chain, prefix))
            if not node.name or (name is not None and name != node.name):
                continue
            if path is not None and prefix != path:
                continue
            chord = _shortcut(ref)
            if shortcut is None or chord == shortcut:
                matches.append(MenuItem._read(app, chain, children, chord))
        app._check()
        check_time()
        return matches


class MenuActions:
    def __init__(self, target: Target):
        self._target = target

    def invoke(self, item: MenuItem):
        """Press one enabled command for the application's focused window.

        An AX error can follow delivery. Inspect the application before retrying.
        """
        with action(self._target, "ax.menu.invoke") as record:
            self._target.check()
            window = self._target.window
            if not isinstance(item, MenuItem) or item._app != window.app:
                raise ValueError("select a menu item from this application instance")
            expected = window._ax()
            ref = item._verify()
            # AppKit's menu bar has no Quartz document window. Bind its command
            # to the current main and focused document immediately before AXPress.
            app = window.app._ax()
            main = optional(app, "AXMainWindow")
            if main is not None and not main.same(expected):
                raise PermissionError("another window is the application's main window")
            focus = optional(app, "AXFocusedWindow")
            if (
                focus is None
                or focus.pid != window.pid
                or focus.window_id != window.id
                or not focus.same(expected)
            ):
                raise PermissionError("target is not the application's focused window")
            self._target.check()
            record.dispatch("AXPress", ref.perform, "AXPress")
        return record.receipt
