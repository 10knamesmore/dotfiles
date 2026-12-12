"""Focused text and numeric controls with bounded read-back."""

import math
from time import monotonic, sleep

from .receipts import action


def _read_back(read, accept, message):
    deadline = monotonic() + 0.5
    while True:
        result = read()
        if accept(result):
            return result
        if monotonic() >= deadline:
            raise TimeoutError(message)
        sleep(0.025)


def _utf16(text):
    return text.encode("utf-16-le")


def _selection(ref, encoded):
    span = ref.get("AXSelectedTextRange")
    if span is None:
        raise ValueError("no readable AX selection")
    start, length = span
    end = start + length
    if not 0 <= start <= end <= len(encoded) // 2:
        raise ValueError("selection lies outside the current text")
    if "AXSelectedTextRanges" in ref.attributes:
        ranges = ref.get("AXSelectedTextRanges")
        if ranges and ranges != [span]:
            raise ValueError("multiple or inconsistent text selections")
    return span


def edit_selection(
    actions, element, operation, *, indices=None, text=None, expected=None
):
    target = actions._target
    with action(target, f"ax.{operation}") as record:
        ref = actions._verify(element)

        def focus():
            if not target.check(keyboard=True).same(ref):
                raise PermissionError("select the application's focused text control")

        focus()
        original = ref.get("AXValue")
        if not isinstance(original, str):
            raise TypeError("focused control has no readable string AXValue")
        encoded = _utf16(original)
        current = _selection(ref, encoded)
        if operation == "replace_selection":
            if not isinstance(text, str):
                raise TypeError("replacement must be a string")
            start, length = current
            end = start + length
            selected = encoded[2 * start : 2 * end].decode("utf-16-le")
            if expected is not None and expected != selected:
                raise ValueError("selected text changed")
            wanted = (encoded[: 2 * start] + _utf16(text) + encoded[2 * end :]).decode(
                "utf-16-le"
            )
            attribute, value = "AXSelectedText", text
            change = wanted != original
            span = None
        else:
            start, end = indices if indices is not None else (0, len(original))
            if (
                type(start) is not int
                or type(end) is not int
                or not 0 <= start <= end <= len(original)
            ):
                raise ValueError(
                    "select a range within the text using Python string indices"
                )
            span = (
                len(_utf16(original[:start])) // 2,
                len(_utf16(original[start:end])) // 2,
            )
            attribute, value = "AXSelectedTextRange", span
            wanted, change = original, span != current

        if change:
            if not ref.writable(attribute):
                raise PermissionError(f"{attribute} is read-only")
            if ref.get("AXValue") != original or _selection(ref, encoded) != current:
                raise RuntimeError("text or selection changed before dispatch")
            focus()
            record.dispatch(attribute, ref.set, attribute, value)

        def read():
            focus()
            if ref.get("AXValue") != wanted:
                return None
            return _selection(ref, _utf16(wanted))

        result = _read_back(
            read,
            lambda actual: actual is not None and (span is None or actual == span),
            "could not confirm the text and selection; inspect the control",
        )
        record.confirm(result)
    return record.receipt


def _number(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("expected a finite numeric value")
    return value


def set_number(actions, element, value, tolerance, max_steps, method):
    with action(actions._target, "ax.set_number") as record:
        ref = actions._verify(element)
        if ref.get("AXRole") not in ("AXSlider", "AXIncrementor", "AXScrollBar"):
            raise ValueError("select a slider, stepper or scroll bar")
        if method not in ("auto", "write", "step"):
            raise ValueError("use auto, write or step")
        if (
            type(max_steps) is not int
            or not 1 <= max_steps <= 500
            or _number(tolerance) < 0
        ):
            raise ValueError("use 1–500 steps and nonnegative tolerance")
        _number(value)
        attributes = ref.attributes
        if "AXEnabled" in attributes and not ref.get("AXEnabled"):
            raise PermissionError("control is disabled")
        for name, sign in [("AXMinValue", 1), ("AXMaxValue", -1)]:
            if name in attributes and sign * (value - _number(ref.get(name))) < 0:
                raise ValueError(f"target outside {name}")

        def read():
            record.observed = _number(actions._verify(element).get("AXValue"))
            return record.observed

        def reached(actual):
            return abs(actual - value) <= tolerance

        current = read()
        if not reached(current):
            if method != "step" and ref.writable("AXValue"):
                record.dispatch(
                    "AXValue", actions._verify(element).set, "AXValue", value
                )
                current = _read_back(
                    read, reached, "AXValue did not reach the requested number"
                )
            elif method == "write":
                raise PermissionError("AXValue is read-only")
            else:
                direction = 1 if value > current else -1
                name = "AXIncrement" if direction > 0 else "AXDecrement"
                if name not in ref.actions:
                    raise NotImplementedError(f"control does not support {name}")
                for _ in range(max_steps):
                    if read() != current:
                        raise RuntimeError("control changed between steps")
                    record.dispatch(name, ref.perform, name)
                    previous = current
                    current = _read_back(
                        read, lambda n, old=previous: n != old, "no movement after step"
                    )
                    if reached(current):
                        break
                    step = (current - previous) * direction
                    if step <= 0 or (value - current) * direction < step / 2:
                        raise RuntimeError(
                            "step moved away or target falls between steps"
                        )
                else:
                    raise RuntimeError("step budget exhausted")
        record.confirm(current)
    return record.receipt
