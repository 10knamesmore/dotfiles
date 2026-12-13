"""Read-only requests to the Pi instance that owns a live session."""

import json
import os
import socket
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

type Record = dict[str, Any]


def agent_dir() -> Path:
    return Path(os.environ["PI_USE_AGENT_DIR"])


@dataclass(frozen=True)
class Peer:
    address: str
    instance_id: str
    session_id: str
    pid: int

    def request(self, op: Literal["info", "entries", "context", "runtime"]) -> Any:
        body = {"op": op, "instanceId": self.instance_id, "sessionId": self.session_id}
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(1 if op == "info" else 5)
            client.connect(self.address)
            client.sendall(json.dumps(body).encode() + b"\n")
            with client.makefile("rb") as stream:
                reply = json.loads(stream.readline())
        if not reply["ok"]:
            raise RuntimeError(reply["error"])
        return reply["data"]


def peers(*, current: bool = False) -> Iterator[Peer]:
    key = "TMPDIR" if sys.platform == "darwin" else "XDG_RUNTIME_DIR"
    directory = Path(os.getenv(key) or f"/tmp/pi-{os.getuid()}") / "pi-sessions"
    for path in directory.glob("*.json"):
        try:
            record = json.loads(path.read_bytes())
            if (
                record["agentDir"] != os.environ["PI_USE_AGENT_DIR"]
                or record["instanceId"] != path.stem
                or not isinstance(record["socket"], str)
            ):
                continue
            peer = Peer(record["socket"], path.stem, record["sessionId"], record["pid"])
        except (OSError, ValueError, KeyError, TypeError):
            # An instance may still be registering, or already shutting down.
            continue
        if current and (
            peer.pid != int(os.environ["PI_USE_PID"])
            or peer.session_id != os.environ["PI_PYTHON_SESSION_ID"]
        ):
            continue
        yield peer


def live_sessions(*, current: bool = False) -> Iterator[tuple[Peer, Record]]:
    for peer in peers(current=current):
        try:
            info = peer.request("info")
            if (
                info["instanceId"] == peer.instance_id
                and info["sessionId"] == peer.session_id
                and info["pid"] == peer.pid
            ):
                yield peer, info
        except (OSError, RuntimeError, ValueError, KeyError, TypeError):
            continue


def runtime() -> Record:
    """Query the current instance afresh, including inactive tools."""
    failure = None
    for peer in peers(current=True):
        try:
            return peer.request("runtime")
        except (OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
            failure = error
    raise RuntimeError(
        "无法连接当前 Pi 会话，请检查 sessions 扩展是否已加载。"
    ) from failure


def tools() -> list[Record]:
    return runtime()["tools"]


def commands() -> list[Record]:
    return runtime()["commands"]


def skills() -> list[Record]:
    return runtime()["skills"]


def extensions() -> list[str]:
    """Paths of extensions that declared tools or commands; not a full inventory."""
    return runtime()["extensions"]


def todo() -> list[Record]:
    return runtime()["todo"]


def subagents() -> list[Record]:
    """This Peer's direct delegations and workflows, keyed by sessionId or workflowId."""
    return runtime()["subagents"]


def board() -> str:
    try:
        return (agent_dir() / "BOARD.md").read_text(encoding="utf-8")
    except FileNotFoundError:
        return ""
