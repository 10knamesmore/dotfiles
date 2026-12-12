"""Temporarily release a specific window from yabai's tiled layout."""

import json
import shutil
import subprocess


class YabaiWindow:
    def __init__(self, window):
        self._window = window
        self._exe = shutil.which("yabai")
        if not self._exe:
            raise FileNotFoundError("yabai_float=True requires yabai on PATH")
        self._id = str(window.id)
        self._restore = False

    def _call(self, *args):
        try:
            result = subprocess.run(
                [self._exe, "-m", *args],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                check=False,
                text=True,
                timeout=2,
            )
        except subprocess.TimeoutExpired as exc:
            raise TimeoutError(f"yabai timed out for window {self._id}") from exc
        if result.returncode:
            reason = result.stderr.strip() or result.stdout.strip()
            raise RuntimeError(f"yabai window {self._id}: {reason}")
        return result.stdout

    def _floating(self):
        row = json.loads(
            self._call("query", "--windows", "id,pid,is-floating", "--window", self._id)
        )
        self._window._check()
        if row["id"] != self._window.id or row["pid"] != self._window.pid:
            raise ReferenceError("yabai window identity changed")
        if not isinstance(row["is-floating"], bool):
            raise TypeError("yabai did not report the window's floating state")
        return row["is-floating"]

    def detach(self, check):
        if self._floating():
            return
        spaces = json.loads(
            self._call("query", "--spaces", "type", "--window", self._id)
        )
        if len(spaces) != 1:
            raise ValueError("select a window on one yabai space")
        if spaces[0]["type"] == "float":
            return
        if spaces[0]["type"] not in ("bsp", "stack"):
            raise ValueError("unknown yabai space layout")
        if self._floating():
            return
        if check is not None:
            check()
        # A timeout can follow a successful toggle. Cleanup must query before
        # deciding whether this window still needs to rejoin the layout.
        self._restore = True
        self._call("window", self._id, "--toggle", "float")
        if not self._floating():
            raise RuntimeError("yabai did not release the tiled window")

    def restore(self):
        if self._restore and self._floating():
            self._call("window", self._id, "--toggle", "float")
            if self._floating():
                raise RuntimeError("yabai did not restore tiling")
