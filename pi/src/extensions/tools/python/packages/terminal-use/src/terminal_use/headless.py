"""Sessions hosted by the Pi process and shared across Python cells."""

import os
import signal
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from .cells import CellRow
from .channel import exchange, request
from .common import SessionBase, SignalTarget, check_target, duration, wait_pattern
from .models import RectInput, project_region, rectangle


def launch(
    argv: Sequence[str] | None = None,
    *,
    cwd: str | None = None,
    env: dict[str, str] | None = None,
    cols: int = 120,
    rows: int = 40,
) -> Session:
    if cols <= 0 or rows <= 0:
        raise ValueError("cols and rows must be positive")
    environment = {
        key: value
        for key, value in {**os.environ, **(env or {})}.items()
        if not key.startswith("KITTY_") and key != "PI_TERMINAL_FD"
    }
    if environment.get("TERM_PROGRAM", "").lower() == "kitty":
        del environment["TERM_PROGRAM"]
        environment.pop("TERM_PROGRAM_VERSION", None)
    environment.update(TERM="xterm-256color", COLORTERM="truecolor")
    if argv is None:
        argv = [environment.get("SHELL") or "/bin/sh"]
    if not argv or isinstance(argv, str):
        raise ValueError("argv must be a nonempty sequence of program arguments")
    info = request(
        "launch",
        argv=list(argv),
        cwd=str(Path(cwd or ".").expanduser().resolve()),
        env=environment,
        cols=cols,
        rows=rows,
    )
    return Session(info)


def list_sessions() -> list[dict[str, Any]]:
    return request("list")


def attach(id: str) -> Session:
    return Session(request("inspect", id=id))


class Session(SessionBase):
    """Natural exit preserves the final screen. Explicit close releases the session."""

    def __init__(self, info: dict[str, Any]):
        super().__init__()
        self._info = info
        self._released = False

    def __repr__(self) -> str:
        return f"Session(id={self.id!r}, pid={self._info['pid']})"

    @property
    def id(self) -> str:
        return self._info["id"]

    @property
    def pid(self) -> int:
        self._require_attached()
        return self._info["pid"]

    @property
    def closed(self) -> bool:
        return self.inspect()["closed"]

    def _require_open(self) -> None:
        self._require_attached()
        if self._released:
            raise RuntimeError(f"Terminal {self.id} has been released")

    def _request(self, action: str, **arguments: Any) -> Any:
        self._require_open()
        return request(action, id=self.id, **arguments)

    def inspect(self) -> dict[str, Any]:
        self._require_attached()
        if not self._released:
            self._info = self._request("inspect")
        return {
            **self._info,
            "argv": list(self._info["argv"]),
            "status": self._info["status"].copy(),
        }

    def read(
        self,
        *,
        rect: RectInput | None = None,
        wait_for: dict[str, str] | None = None,
        timeout: float = 0.0,
        trim_trailing_spaces: bool = True,
        cells: bool = False,
    ) -> dict[str, Any]:
        region = rectangle(rect)
        matcher = wait_pattern(wait_for, timeout)
        deadline = time.monotonic() + timeout
        options: dict[str, Any] = {
            "rect": region,
            "trim": trim_trailing_spaces,
            "cells": cells,
            "timeout": 0.0,
        }
        while True:
            self._require_open()
            seq, snapshot = exchange("read", id=self.id, **options)
            text = "\n".join(snapshot["lines"])
            matched = matcher is None or matcher.search(text) is not None
            finished = snapshot["status"]["kind"] != "running"
            remaining = deadline - time.monotonic()
            if matched or finished or remaining <= 0:
                break
            # Pi observes changes since this snapshot, including during regex matching.
            options.update(after=seq, timeout=remaining)

        self._info.update(cols=snapshot["cols"], rows=snapshot["rows"])
        screen = {
            "session_id": self.id,
            "full_size": {"cols": snapshot["cols"], "rows": snapshot["rows"]},
            "lines": snapshot["lines"],
            "text": text,
            "cursor": {
                "x": snapshot["cursorX"],
                "y": snapshot["cursorY"],
                "visible": snapshot["cursorVisible"],
            },
            "alternate_screen": snapshot["alternateScreen"],
            "application_cursor": snapshot["applicationCursor"],
            "bracketed_paste": snapshot["bracketedPaste"],
            "status": snapshot["status"],
            "wait": {
                "matched": matched,
                "timed_out": not matched and not finished,
                "pattern_supplied": matcher is not None,
            },
            "cells": None,
        }
        _, _, width, height = project_region(screen, region)
        if (memory := snapshot.get("cells")) is not None:
            screen["cells"] = [CellRow(memory, y, width, height) for y in range(height)]
        elif cells and not (width and height):
            screen["cells"] = [[] for _ in range(height)]
        return screen

    def history(self, *, ansi: bool = False) -> str:
        return self._request("history", ansi=ansi)

    def resize(self, *, cols: int, rows: int) -> dict[str, Any]:
        if cols <= 0 or rows <= 0:
            raise ValueError("cols and rows must be positive")
        result = self._request("resize", cols=cols, rows=rows)
        self._info.update(result["actual"])
        return result

    def signal(
        self, signal_name: str | int, *, target: SignalTarget = "foreground"
    ) -> None:
        check_target(target)
        if isinstance(signal_name, str):
            name = "SIG" + signal_name.upper().removeprefix("SIG")
            try:
                signal_name = signal.Signals[name]
            except KeyError:
                raise ValueError(f"Unknown signal: {signal_name}") from None
        self._request("signal", signal=int(signal_name), target=target)

    def wait(self, *, timeout: float = 5.0) -> dict[str, Any]:
        return self._wait("wait", timeout)

    def close(self, *, timeout: float = 5.0) -> dict[str, Any]:
        return self._wait("close", timeout)

    def _wait(self, op: str, timeout: float) -> dict[str, Any]:
        self._require_attached()
        duration(timeout, "timeout")
        if self._released:
            return {
                "closed": True,
                "timed_out": False,
                "status": self._info["status"].copy(),
            }
        result = self._request(op, timeout=timeout)
        if op == "close" and result["closed"]:
            self._info.update(closed=True, status=result["status"].copy())
            self._released = True
        return result
