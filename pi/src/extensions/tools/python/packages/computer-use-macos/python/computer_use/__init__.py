"""macOS Computer Use for an interactive PiPython worker."""

from .accessibility import Element
from .desktop import Application, Display, Session, Shot, VirtualDisplay, Window
from .menus import MenuItem
from .receipts import Receipt

__all__ = [
    "Application",
    "Display",
    "Element",
    "MenuItem",
    "Receipt",
    "Session",
    "Shot",
    "VirtualDisplay",
    "Window",
    "connect",
]

_session: Session | None = None


def connect() -> Session:
    """Open one exclusive desktop session. Keep the returned object across REPL cells."""
    global _session
    if _session is not None and _session.status != "active":
        _session.close()
    _session = Session()
    return _session


def _close_all():
    if _session is not None:
        _session.close()
