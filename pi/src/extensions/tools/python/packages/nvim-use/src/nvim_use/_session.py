"""Lazily attach the Python worker to Pi's paired Neovim instance."""

import atexit
import os
import threading
import time
from collections.abc import Callable, Generator
from concurrent.futures import Future
from contextlib import contextmanager
from typing import Any, Self, TypeVar

from pynvim import Nvim

from ._connection import Connection, Target, bridge, seconds
from ._diagnostics import event
from ._lsp import Lsp

T = TypeVar("T")
_target: Target | None = None
_current: "Session | None" = None


class Session:
    """Use current() to obtain the agent connection for the current Pi pairing.

    run() callbacks receive native pynvim.Nvim on a persistent RPC thread. Native
    handles are valid only on this connection, inside its callbacks. disconnect()
    closes the agent socket and leaves Pi paired to the editor.
    """

    def __init__(self, target: Target, timeout: float) -> None:
        self.instance_id = target.instance_id
        self._notification_handler: Callable[[Nvim, str, list[Any]], None] | None = None
        self._responses: dict[str, Future[Any]] = {}
        self._responses_lock = threading.Lock()
        self._connection = Connection(target, self._notification, timeout)
        self.lsp = Lsp(self)
        event(
            "connect",
            "completed",
            instance_id=self.instance_id,
            session_id=target.session_id,
        )

    @property
    def closed(self) -> bool:
        """Report whether the RPC connection has closed or started disconnecting."""
        return self._connection.closed

    def _notification(self, nv: Nvim, name: str, args: list[Any]) -> None:
        if name == "pi_nvim_lsp":
            token, response = args
            with self._responses_lock:
                future = self._responses.pop(token, None)
            if future is not None and not future.done():
                future.set_result(response)
        elif self._notification_handler is not None:
            self._notification_handler(nv, name, args)

    @contextmanager
    def _operation(self, label: str) -> Generator[None]:
        self._connection.check_thread()
        started = time.monotonic()
        event(label, "started", instance_id=self.instance_id)
        try:
            self._connection.call(
                lambda nv: bridge(nv, "", "begin_operation", label), 5
            )
            try:
                yield
            finally:
                if not self.closed:
                    self._connection.call(lambda nv: bridge(nv, "", "end_operation"), 5)
        except BaseException as error:
            event(
                label,
                "failed",
                instance_id=self.instance_id,
                error_type=type(error).__name__,
                duration_ms=round((time.monotonic() - started) * 1000),
            )
            raise
        else:
            event(
                label,
                "completed",
                instance_id=self.instance_id,
                duration_ms=round((time.monotonic() - started) * 1000),
            )

    def run(self, action: Callable[[Nvim], T], *, timeout: float = 30) -> T:
        """Execute a synchronous callback with native pynvim and return its value.

        timeout is in seconds. Timeout or Python interruption closes this attachment
        to stop further queued callback work. LSP requests have separate cancellation
        and keep the connection alive. Call display_image() on the cell thread.
        """
        seconds(timeout)
        with self._operation("native"):
            return self._connection.call(action, timeout)

    def lua(self, code: str, *args: Any, timeout: float = 30) -> Any:
        """Execute Lua with native nvim_exec_lua arguments and return its RPC result."""
        seconds(timeout)
        with self._operation("lua"):
            return self._connection.call(lambda nv: nv.exec_lua(code, *args), timeout)

    def command(self, command: str, *, timeout: float = 30) -> None:
        """Execute an Ex command; mutations and saving follow that command's semantics."""
        seconds(timeout)
        with self._operation("command"):
            self._connection.call(lambda nv: nv.command(command), timeout)

    def on_notification(
        self, handler: Callable[[Nvim, str, list[Any]], None] | None
    ) -> None:
        """Set the handler for native notifications such as nvim_buf_lines_event.

        The handler runs on the RPC thread, receives native pynvim and may use its
        APIs. Register native subscriptions with run(); pass None to clear the handler.
        """
        self._connection.check_thread()
        if self.closed:
            raise ConnectionError("Neovim connection is closed")
        self._notification_handler = handler

    def disconnect(self) -> None:
        """Close this worker's connection. Pi stays paired; current() can reconnect."""
        global _current
        self._connection.check_thread()
        try:
            if not self.closed:
                self._connection.call(lambda nv: bridge(nv, "", "disconnect"), 2)
        finally:
            self._connection.stop()
            if _current is self:
                _current = None
        event("disconnect", "completed", instance_id=self.instance_id)

    def __enter__(self) -> Self:
        if self.closed:
            raise ConnectionError("Neovim connection is closed")
        return self

    def __exit__(self, *_args: object) -> None:
        self.disconnect()

    def __repr__(self) -> str:
        return f"Session(instance_id={self.instance_id!r}, closed={self.closed})"


def _release() -> None:
    """A lost agent socket must not prevent the next cell from running."""
    session = _current
    if session is None:
        return
    try:
        session.disconnect()
    except Exception as error:  # noqa: BLE001 - The editor may already have revoked the channel.
        event(
            "disconnect",
            "failed",
            instance_id=session.instance_id,
            error_type=type(error).__name__,
        )


def _configure_worker(session_id: str, cwd: str) -> Callable[[object], None]:
    """Capture worker identity at startup and return the per-cell target setter."""
    pid = os.getpid()

    def set_target(value: object) -> None:
        global _target
        match value:
            case None:
                target = None
            case {"instance_id": str(instance), "pairing_id": str(pair)} if (
                instance and pair
            ):
                target = Target(instance, pair, session_id, cwd, pid)
            case _:
                raise ValueError("Invalid Neovim pairing in Python execution request")
        if target != _target:
            _release()
            _target = target

    return set_target


def current(*, timeout: float = 10) -> Session:
    """Reuse or open the agent connection for the pairing supplied with this cell.

    timeout is the connection deadline in seconds. After Pi changes the pairing,
    call current() again in a new cell to obtain a fresh session.
    """
    global _current
    if threading.current_thread() is not threading.main_thread():
        raise RuntimeError("Call nvim.current() on the Python cell's main thread")
    if _target is None:
        raise ConnectionError("No paired Neovim instance. Run /nvim in Pi to pair one.")
    seconds(timeout)
    if _current is None or _current.closed:
        try:
            _current = Session(_target, timeout)
        except BaseException as error:
            event(
                "connect",
                "failed",
                instance_id=_target.instance_id,
                error_type=type(error).__name__,
            )
            raise
    return _current


atexit.register(_release)
