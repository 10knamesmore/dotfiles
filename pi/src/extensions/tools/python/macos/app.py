"""Identity and installation lock shared by PiPython installers and launchers."""

import ctypes
import fcntl
import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from time import monotonic, sleep

APP = Path.home() / "Applications/PiPython.app"
BINARY = Path("Contents/MacOS/PiPython")
BUNDLE_ID = "local.wanger.PiPython"
PROJECT = Path(__file__).resolve().parents[1]


def has_graphic_access() -> bool:
    # Security/AuthSession.h: check callerSecuritySession before loading AppKit.
    security = ctypes.CDLL("/System/Library/Frameworks/Security.framework/Security")
    session, attrs = ctypes.c_uint32(), ctypes.c_uint32()
    status = security.SessionGetInfo(-1, ctypes.byref(session), ctypes.byref(attrs))
    return status == 0 and bool(attrs.value & 0x0010)  # sessionHasGraphicAccess


@contextmanager
def installation_lock(*, replace: bool = False) -> Iterator[None]:
    # The directory stays in place across bundle swaps. A shared lock covers
    # LaunchServices startup too, before the new instance has a PID we can see.
    fd = os.open(APP.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        mode = fcntl.LOCK_EX if replace else fcntl.LOCK_SH
        deadline = monotonic() + 15
        while True:
            try:
                fcntl.flock(fd, mode | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if monotonic() >= deadline:
                    raise SystemExit(
                        "PiPython 正在使用或更新中，请关闭相关会话后重试。"
                    )
                sleep(0.25)
        yield
    finally:
        os.close(fd)
