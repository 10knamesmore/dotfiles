"""Lazy row views of a shared screen snapshot."""

from multiprocessing.shared_memory import SharedMemory
from struct import Struct
from typing import Any

_CELL = Struct("<IHHII")


def _color(value: int) -> dict[str, str | int]:
    if value == 0:
        return {"kind": "default"}
    if value >> 24 == 1:
        return {"kind": "indexed", "index": value & 255}
    return {
        "kind": "rgb",
        "red": (value >> 16) & 255,
        "green": (value >> 8) & 255,
        "blue": value & 255,
    }


class CellRow:
    def __init__(self, memory: SharedMemory, y: int, width: int, height: int):
        # A row may outlive both its screen dict and the terminal.
        self._memory = memory
        self._indices = range(y * width, (y + 1) * width)
        self._text_start = width * height * _CELL.size

    def __len__(self) -> int:
        return len(self._indices)

    def __getitem__(self, x: int | slice) -> dict[str, Any] | list[dict[str, Any]]:
        indices = self._indices[x]
        if isinstance(indices, range):
            return [self._cell(index) for index in indices]
        return self._cell(indices)

    def _cell(self, index: int) -> dict[str, Any]:
        data = self._memory.buf
        assert data is not None
        offset, length, flags, fg, bg = _CELL.unpack_from(data, index * _CELL.size)
        start = self._text_start + offset
        return {
            "text": bytes(data[start : start + length]).decode("utf-8"),
            "wide": bool(flags & 1),
            "wide_continuation": bool(flags & 2),
            "bold": bool(flags & 4),
            "dim": bool(flags & 8),
            "italic": bool(flags & 16),
            "underline": bool(flags & 32),
            "inverse": bool(flags & 64),
            "foreground": _color(fg),
            "background": _color(bg),
        }
