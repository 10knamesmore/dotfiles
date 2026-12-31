"""Discover responsive Neovim instances in the current user's runtime directory."""

import json
import os
import socket
import stat
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict

import msgpack
import psutil


@dataclass(frozen=True)
class InstanceInfo:
    """Snapshot from instances(); paired_session_id identifies the UI pairing only."""

    instance_id: str
    pid: int
    cwd: str
    current_file: str
    workspace_roots: tuple[str, ...]
    rex_block: str | None
    paired_session_id: str | None


class Record(TypedDict):
    instance_id: str
    pid: int
    started_at: int
    socket: str
    rex_block: str | None


def runtime_directory() -> Path:
    """Return the shared registry directory: Linux runtime memory or macOS user temp."""
    variable = "TMPDIR" if sys.platform == "darwin" else "XDG_RUNTIME_DIR"
    value = os.environ.get(variable)
    if not value:
        raise RuntimeError(f"{variable} must be set to locate Neovim instances")
    return Path(value) / "pi-nvim"


def resolve_record(instance_id: str) -> Record:
    """Check the registry entry and process before opening its socket."""
    if not instance_id or Path(instance_id).name != instance_id:
        raise ValueError("Invalid Neovim instance ID")
    path = runtime_directory() / f"{instance_id}.json"
    try:
        record: Record = json.loads(path.read_text())
        process = psutil.Process(record["pid"])
        if (
            record["instance_id"] == instance_id
            and process.uids().real == os.getuid()
            and process.create_time() <= record["started_at"] + 1
            and stat.S_ISSOCK(Path(record["socket"]).stat().st_mode)
        ):
            return record
    except (OSError, psutil.Error, ValueError, KeyError, TypeError):
        pass
    raise ConnectionError(
        f"Neovim instance {instance_id!r} is unavailable. Check nvim.instances()."
    )


def _inspect(record: Record) -> InstanceInfo:
    # A single RPC on a short-lived socket avoids registering a worker for each editor.
    instance_id = record["instance_id"]
    params = ["return require('pi_bridge').details(0, ...)", [instance_id]]
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(1.5)
        sock.connect(record["socket"])
        sock.sendall(msgpack.packb([0, 1, "nvim_exec_lua", params]))
        with sock.makefile("rb", buffering=0) as stream:
            for frame in msgpack.Unpacker(stream):
                if frame[:2] != [1, 1]:
                    continue
                _, _, error, details = frame
                if error is not None:
                    raise ConnectionError(str(error))
                return InstanceInfo(
                    instance_id=instance_id,
                    pid=record["pid"],
                    cwd=details["cwd"],
                    current_file=details["current_file"],
                    workspace_roots=tuple(details["workspace_roots"]),
                    rex_block=record["rex_block"],
                    paired_session_id=details["session_id"],
                )
    raise ConnectionError("Neovim closed the discovery socket")


def instances() -> list[InstanceInfo]:
    """List responsive local editors, including unpaired ones and other Pi sessions' editors."""
    result = []
    for path in runtime_directory().glob("*.json"):
        try:
            result.append(_inspect(resolve_record(path.stem)))
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return sorted(
        result, key=lambda info: (info.cwd, info.current_file, info.instance_id)
    )
