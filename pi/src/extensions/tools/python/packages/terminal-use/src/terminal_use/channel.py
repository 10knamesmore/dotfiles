"""Synchronous JSON Lines channel to the terminal owner in Pi."""

import itertools
import json
import os
import socket
import threading
from functools import cache
from multiprocessing.shared_memory import SharedMemory
from typing import Any

_lock = threading.Lock()
_sequences = itertools.count(1)
_pending = bytearray()


@cache
def _connection() -> socket.socket:
    fd = os.environ.get("PI_TERMINAL_FD")
    if fd is None:
        raise RuntimeError("Headless terminals require a Pi Python worker")
    channel = socket.socket(fileno=int(fd))
    channel.set_inheritable(False)
    channel.setblocking(True)
    return channel


def _send(channel: socket.socket, **message: Any) -> None:
    frame = json.dumps(message, separators=(",", ":"), allow_nan=False)
    channel.sendall(frame.encode() + b"\n")


def _receive(channel: socket.socket) -> dict[str, Any]:
    # Keep partial frames across KeyboardInterrupt, including large history replies.
    start = 0
    while (end := _pending.find(b"\n", start)) < 0:
        start = len(_pending)
        chunk = channel.recv(65536)
        if not chunk:
            raise ConnectionError("Pi closed the terminal channel")
        _pending.extend(chunk)
    frame = _pending[:end]
    del _pending[: end + 1]
    return json.loads(frame)


def exchange(op: str, **fields: Any) -> tuple[int, Any]:
    with _lock:
        channel = _connection()
        seq = next(_sequences)
        _send(channel, seq=seq, op=op, **fields)
        while True:
            reply = _receive(channel)
            if reply["seq"] != seq:
                continue
            if "error" in reply:
                raise RuntimeError(reply["error"])
            result = reply["result"]
            if op == "read" and (name := result.get("cells")):
                # Pi unlinks the name on acknowledgement or the next request.
                result["cells"] = SharedMemory(name=name.removeprefix("/"), track=False)
                _send(channel, op="attached", name=name)
            return seq, result


def request(op: str, **fields: Any) -> Any:
    return exchange(op, **fields)[1]
