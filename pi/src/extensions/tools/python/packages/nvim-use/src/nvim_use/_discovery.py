"""Resolve Pi's paired Neovim instance from its private runtime record."""

import json
import os
import stat
import sys
from pathlib import Path

import psutil


def runtime_directory() -> Path:
    """Return the shared registry directory: Linux runtime memory or macOS user temp."""
    variable = "TMPDIR" if sys.platform == "darwin" else "XDG_RUNTIME_DIR"
    value = os.environ.get(variable)
    if not value:
        raise RuntimeError(f"{variable} must be set to locate the paired Neovim")
    return Path(value) / "pi-nvim"


def resolve_socket(instance_id: str) -> str:
    """Read only the requested record; the Lua handshake verifies the pairing."""
    if Path(instance_id).name != instance_id:
        raise ValueError("Invalid Neovim instance ID")
    path = runtime_directory() / f"{instance_id}.json"
    try:
        record = json.loads(path.read_text())
        process = psutil.Process(record["pid"])
        socket = record["socket"]
        if (
            record["instance_id"] == instance_id
            and process.uids().real == os.getuid()
            and process.create_time() <= record["started_at"] + 1
            and stat.S_ISSOCK(Path(socket).stat().st_mode)
        ):
            return socket
    except (FileNotFoundError, ProcessLookupError, psutil.NoSuchProcess):
        pass
    raise ConnectionError(
        f"Neovim instance {instance_id!r} is unavailable. Check the pairing with /nvim."
    )
