"""Input events and session options shared by both terminal backends."""

import base64
import math
import re
import time
from abc import ABC, abstractmethod
from collections.abc import Sequence
from typing import Any, Literal

SignalTarget = Literal["foreground", "process", "process_group"]

KEY_ALIASES = {
    "return": "enter",
    "esc": "escape",
    "prior": "page_up",
    "pageup": "page_up",
    "next": "page_down",
    "pagedown": "page_down",
    " ": "space",
    "`": "grave_accent",
    "grave": "grave_accent",
    "-": "minus",
    "=": "equal",
    "[": "left_bracket",
    "bracketleft": "left_bracket",
    "]": "right_bracket",
    "bracketright": "right_bracket",
    "\\": "backslash",
    ";": "semicolon",
    "'": "apostrophe",
    ".": "period",
    ",": "comma",
    "/": "slash",
    "control": "ctrl",
    "cmd": "super",
}
MODIFIERS = {"ctrl", "shift", "alt", "super"}


def duration(value: float, name: str) -> None:
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"{name} must be finite and nonnegative")


def check_target(target: SignalTarget) -> None:
    if target not in ("foreground", "process", "process_group"):
        raise ValueError("Unknown signal target")


def wait_pattern(
    wait_for: dict[str, str] | None, timeout: float
) -> re.Pattern[str] | None:
    duration(timeout, "timeout")
    if wait_for is None:
        if timeout:
            raise ValueError("timeout requires wait_for")
        return None
    if set(wait_for) not in ({"contains"}, {"regex"}):
        raise ValueError("wait_for must contain exactly one of contains or regex")
    pattern = next(iter(wait_for.values()))
    if not pattern or timeout <= 0:
        raise ValueError("Waiting requires a nonempty pattern and positive timeout")
    return re.compile(re.escape(pattern) if "contains" in wait_for else pattern)


def key_name(keys: Sequence[str]) -> str:
    names = [KEY_ALIASES.get(key.lower(), key.lower()) for key in keys]
    if sum(name not in MODIFIERS for name in names) != 1:
        raise ValueError(
            "Pass one base key and separate modifiers, for example send_key('ctrl', 'c')"
        )
    return "+".join(names)


def encode_event(event: dict[str, Any]) -> dict[str, Any]:
    kind = event["kind"]
    if kind == "key":
        return {"kind": kind, "key": key_name(event["keys"])}
    if kind in ("text", "paste"):
        if not isinstance(event["text"], str):
            raise TypeError("text must be a string")
        return {"kind": kind, "text": event["text"]}
    if kind == "raw":
        return {"kind": kind, "data": base64.b64encode(event["data"]).decode("ascii")}
    if kind != "mouse":
        raise ValueError(f"Unknown input kind: {kind}")
    result = dict(event)
    if result["action"] not in ("press", "release", "move", "scroll"):
        raise ValueError("Unknown mouse action")
    for coordinate in ("col", "row"):
        if not isinstance(result[coordinate], int) or result[coordinate] < 0:
            raise ValueError(f"{coordinate} must be a nonnegative integer")
    result["modifiers"] = [modifier.lower() for modifier in result.get("modifiers", [])]
    if any(modifier not in MODIFIERS for modifier in result["modifiers"]):
        raise ValueError("Unknown mouse modifier")
    if result["action"] == "scroll":
        result["steps"] = result.get("steps", 1)
        if (
            result["direction"] not in ("up", "down", "left", "right")
            or result["steps"] <= 0
        ):
            raise ValueError("Scroll requires a direction and positive steps")
    elif result["action"] == "move" and result.get("button") is None:
        return result
    elif result["button"] not in ("left", "middle", "right"):
        raise ValueError("Mouse button must be left, middle or right")
    return result


class SessionBase(ABC):
    def __init__(self) -> None:
        self._detached = False

    def detach(self) -> None:
        self._detached = True

    def _require_attached(self) -> None:
        if self._detached:
            raise RuntimeError("This handle is detached; attach the terminal again")

    @abstractmethod
    def _request(self, action: str, **arguments: Any) -> Any: ...

    def input(
        self, events: Sequence[dict[str, Any]], *, delay: float = 0.0
    ) -> list[bool]:
        """Validate the batch before sending. Delay is in milliseconds between events."""
        duration(delay, "delay")
        encoded = [encode_event(event) for event in events]
        if not delay:
            return self._request("input", events=encoded)
        sent = []
        for index, event in enumerate(encoded):
            if index:
                time.sleep(delay / 1000)
            sent.extend(self._request("input", events=[event]))
        return sent

    def send_text(self, text: str) -> None:
        self.input([{"kind": "text", "text": text}])

    def send_key(self, *keys: str) -> bool:
        return self.input([{"kind": "key", "keys": keys}])[0]

    def paste(self, text: str) -> None:
        self.input([{"kind": "paste", "text": text}])

    def write(self, data: bytes) -> None:
        self.input([{"kind": "raw", "data": data}])

    def mouse_down(
        self, *, col: int, row: int, button: str = "left", modifiers: Sequence[str] = ()
    ) -> bool:
        return self._mouse(("press",), col, row, modifiers, button=button)[0]

    def mouse_up(
        self, *, col: int, row: int, button: str = "left", modifiers: Sequence[str] = ()
    ) -> bool:
        return self._mouse(("release",), col, row, modifiers, button=button)[0]

    def mouse_move(
        self,
        *,
        col: int,
        row: int,
        button: str | None = None,
        modifiers: Sequence[str] = (),
    ) -> bool:
        return self._mouse(("move",), col, row, modifiers, button=button)[0]

    def click(
        self, *, col: int, row: int, button: str = "left", modifiers: Sequence[str] = ()
    ) -> list[bool]:
        return self._mouse(("press", "release"), col, row, modifiers, button=button)

    def scroll(
        self,
        *,
        col: int,
        row: int,
        direction: str,
        steps: int = 1,
        modifiers: Sequence[str] = (),
    ) -> bool:
        return self._mouse(
            ("scroll",), col, row, modifiers, direction=direction, steps=steps
        )[0]

    def _mouse(
        self,
        actions: tuple[str, ...],
        col: int,
        row: int,
        modifiers: Sequence[str],
        **options: Any,
    ) -> list[bool]:
        return self.input(
            [
                {
                    "kind": "mouse",
                    "action": action,
                    "col": col,
                    "row": row,
                    "modifiers": modifiers,
                    **options,
                }
                for action in actions
            ]
        )
