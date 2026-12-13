"""Discover sessions by header, including files outside the default directory."""

import os
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

from ._history import Message, instant
from ._runtime import agent_dir, live_sessions
from ._session import (
    Hit,
    Role,
    Scope,
    Session,
    Time,
    check_limit,
    find,
    records,
    time_range,
)

type Directory = str | Path | None


def _live(*, current: bool = False) -> Iterator[Session]:
    for peer, info in live_sessions(current=current):
        try:
            yield Session(
                peer.session_id,
                info["cwd"],
                Path(info["file"]) if info.get("file") else None,
                instant(info["lastActivity"]),
                peer,
                info,
            )
        except (OSError, KeyError, TypeError, ValueError, OverflowError):
            continue


def _saved(file: Path) -> Session:
    header = next(records(file), None)
    if (
        header is None
        or header["type"] != "session"
        or not isinstance(header["id"], str)
        or not isinstance(header.get("cwd"), str)
    ):
        raise ValueError(f"找不到 Pi 会话头：{file}")
    updated = datetime.fromtimestamp(file.stat().st_mtime, UTC)
    return Session(header["id"], header["cwd"], file, updated)


def current() -> Session:
    """Use both PID and session ID: a process may host multiple Pi sessions."""
    if session := next(_live(current=True), None):
        return session
    if file := os.getenv("PI_USE_SESSION_FILE"):
        saved = _saved(Path(file))
        if saved.id == os.environ["PI_PYTHON_SESSION_ID"]:
            return saved
    raise RuntimeError("当前 Pi 会话未注册，也没有可读取的会话文件。")


def _discover() -> Iterator[Session]:
    seen = set()
    for session in _live():
        if session.file:
            seen.add(session.file.resolve())
        yield session

    root = agent_dir() / "sessions"
    paths = set(root.rglob("*.jsonl"))
    if directory := os.getenv("PI_USE_SESSION_DIR"):
        paths.update(Path(directory).glob("*.jsonl"))
    if file := os.getenv("PI_USE_SESSION_FILE"):
        paths.add(Path(file))
    for path in paths:
        try:
            resolved = path.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            yield _saved(path)
        except (OSError, ValueError, RuntimeError):
            continue


def _filter(
    candidates: Iterator[Session],
    cwd: Directory,
    project: Directory,
    group: str | None,
    since: Time,
    until: Time,
    limit: int | None,
) -> list[Session]:
    check_limit(limit)
    if group is not None and not group:
        raise ValueError("group 不能为空")
    start, end = time_range(since, until)
    exact = Path(cwd).expanduser().resolve() if cwd else None
    root = name = None
    if project:
        path = Path(project).expanduser()
        if isinstance(project, str) and path.name == project and project != "..":
            name = project
        else:
            root = path.resolve()
    found = []
    for session in candidates:
        if not start <= session.updated_at < end:
            continue
        if group is not None and session.group != group:
            continue
        if not (exact or root or name):
            found.append(session)
            continue
        try:
            path = Path(session.cwd).resolve()
        except (OSError, ValueError, RuntimeError):
            continue
        if exact and path != exact:
            continue
        if root and not path.is_relative_to(root):
            continue
        if name and name not in path.parts:
            continue
        found.append(session)
    found.sort(key=lambda s: s.updated_at, reverse=True)
    return found[:limit]


def online(
    *,
    cwd: Directory = None,
    project: Directory = None,
    group: str | None = None,
    since: Time = None,
    until: Time = None,
    limit: int | None = None,
) -> list[Session]:
    """Live instances, optionally only those in one collaboration group."""
    return _filter(_live(), cwd, project, group, since, until, limit)


def sessions(
    *,
    cwd: Directory = None,
    project: Directory = None,
    group: str | None = None,
    since: Time = None,
    until: Time = None,
    limit: int | None = None,
) -> list[Session]:
    """Live and saved sessions ordered by update time, in [since, until).

    `group` keeps one collaboration group and drops ungrouped sessions.
    """
    return _filter(_discover(), cwd, project, group, since, until, limit)


def session(prefix: str) -> Session:
    """Resolve an exact session ID or a prefix unique across all projects."""
    if not prefix:
        raise ValueError("会话 ID 不能为空")
    matches = [s for s in _discover() if s.id.startswith(prefix)]
    if not matches:
        raise LookupError(f"找不到 Pi 会话：{prefix}")
    exact = [s for s in matches if s.id == prefix]
    matches = exact or matches
    if len(matches) != 1:
        raise LookupError(f"有 {len(matches)} 个匹配的 Pi 会话：{prefix}")
    return matches[0]


def search(
    query: str,
    *,
    cwd: Directory = None,
    project: Directory = None,
    role: Role = None,
    scope: Scope = "branch",
    include_tools: bool = False,
    since: Time = None,
    until: Time = None,
    limit: int | None = 20,
) -> list[Hit]:
    """Search by message time in recently updated sessions first."""
    return find(
        sessions(cwd=cwd, project=project),
        query,
        role,
        scope,
        include_tools,
        since,
        until,
        limit,
        skip_unreadable=True,
    )


def context() -> list[Message]:
    """Visible messages in Pi's current session projection."""
    return current().messages(scope="context")
