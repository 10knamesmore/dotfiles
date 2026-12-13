"""Read a session's persisted tree or its in-memory entries when no file exists."""

from __future__ import annotations

import json
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import cached_property
from pathlib import Path
from typing import Literal
from urllib.parse import quote

from . import _history
from ._history import Branch, Message, ToolCall, instant
from ._runtime import Peer, Record, agent_dir

type Scope = Literal["branch", "tree", "context"]
type Role = str | Collection[str] | None
type Time = str | datetime | None
type Kind = Literal["peer", "subagent"]

_DIALOGUE = {"user", "assistant", "custom"}
_SUMMARIES = {"branchSummary", "compactionSummary"}
_OUTPUT = {"toolResult", "bashExecution"}
_COLLABORATION = "pi-collaboration"


def records(file: Path, *, marker: str | None = None) -> Iterator[Record]:
    """Parse Pi entries, skipping lines whose JSON text lacks `marker`."""
    needle = marker.encode() if marker else None
    with file.open("rb") as stream:
        for line in stream:
            if needle is not None and needle not in line:
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                # Pi also skips malformed lines. Never repair a partial write.
                continue
            if isinstance(entry, dict) and "type" in entry and "id" in entry:
                yield entry


@dataclass(frozen=True)
class Collaboration:
    """Role that the collaboration runtime recorded for a background session."""

    kind: Kind
    label: str | None = None
    group: str | None = None
    parent_session_id: str | None = None


def _text(source: Record, key: str) -> str | None:
    value = source.get(key)
    return value if isinstance(value, str) and value else None


def collaboration(source: Record) -> Collaboration | None:
    """Read identity fields from peer info or a `pi-collaboration` entry payload."""
    kind = source.get("kind")
    if kind not in {"peer", "subagent"}:
        return None
    return Collaboration(
        kind,
        _text(source, "label"),
        _text(source, "group"),
        _text(source, "parentSessionId"),
    )


def own_collaboration(
    entries: Iterable[Record], session_id: str
) -> Collaboration | None:
    """Latest collaboration entry that names `session_id` itself.

    A fork copies its parent's entries. An entry for another ID describes the
    ancestor, so this session keeps no role instead of inheriting one.
    """
    found = None
    for entry in entries:
        data = entry.get("data")
        if (
            entry["type"] == "custom"
            and entry.get("customType") == _COLLABORATION
            and isinstance(data, dict)
            and data.get("sessionId") == session_id
            and (parsed := collaboration(data)) is not None
        ):
            found = parsed
    return found


def time_range(since: Time, until: Time) -> tuple[datetime, datetime]:
    def local(value: Time, fallback: datetime) -> datetime:
        if value is None:
            return fallback
        return instant(value) if isinstance(value, str) else value.astimezone()

    return local(since, datetime.min.replace(tzinfo=UTC)), local(
        until, datetime.max.replace(tzinfo=UTC)
    )


def roles(role: Role, scope: Scope, include_tools: bool) -> set[str]:
    if scope not in {"branch", "tree", "context"}:
        raise ValueError("scope 仅支持 branch、tree 或 context")
    if role is not None:
        return {role} if isinstance(role, str) else set(role)
    selected = _DIALOGUE.copy()
    if scope == "context":
        selected.update(_SUMMARIES)
    if include_tools:
        selected.update(_OUTPUT)
    return selected


def check_limit(limit: int | None) -> None:
    if limit is not None and limit < 0:
        raise ValueError("limit 不能为负数")


@dataclass(frozen=True)
class Session:
    """Session metadata at discovery time. Fetch a new Session for fresh live state."""

    id: str
    cwd: str
    file: Path | None = field(repr=False)
    updated_at: datetime
    _peer: Peer | None = field(default=None, repr=False)
    _info: Record = field(default_factory=dict, repr=False)

    @property
    def online(self) -> bool:
        return self._peer is not None

    @property
    def instance_id(self) -> str | None:
        return self._info.get("instanceId")

    @property
    def pid(self) -> int | None:
        return self._info.get("pid")

    @cached_property
    def name(self) -> str | None:
        if self.online:
            return self._info.get("name")
        name = None
        if self.file:
            for entry in records(self.file, marker='"session_info"'):
                if entry["type"] == "session_info":
                    name = entry["name"].strip() or None
        return name

    @cached_property
    def _collaboration(self) -> Collaboration | None:
        if self.online and (live := collaboration(self._info)) is not None:
            return live
        if self.file and self.file.is_file():
            return own_collaboration(
                records(self.file, marker=f'"{_COLLABORATION}"'), self.id
            )
        return None

    @property
    def kind(self) -> Kind | None:
        """Peer or Subagent role, or None if no collaboration identity is recorded."""
        return self._collaboration.kind if self._collaboration else None

    @property
    def label(self) -> str | None:
        return self._collaboration.label if self._collaboration else None

    @property
    def group(self) -> str | None:
        """Shared group name, or None when ungrouped."""
        return self._collaboration.group if self._collaboration else None

    @property
    def parent_session_id(self) -> str | None:
        """Delegating Peer ID for a Subagent. Peers do not have parents."""
        return self._collaboration.parent_session_id if self._collaboration else None

    @property
    def last_error(self) -> str | None:
        """Last failure reported by the live instance; None offline."""
        return _text(self._info, "lastError") if self.online else None

    @cached_property
    def profile(self) -> str:
        if self.kind == "subagent":
            return ""
        if self.online:
            return self._info["profile"]
        path = agent_dir() / "profiles" / f"{quote(self.id, safe='')}.md"
        try:
            return path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return ""

    @cached_property
    def header(self) -> Record:
        if self.file and self.file.is_file():
            return next(records(self.file))
        return self._request("entries")["header"]

    @property
    def created_at(self) -> datetime:
        return instant(self.header["timestamp"])

    @cached_property
    def _settings(self) -> tuple[str | None, str]:
        model = None
        thinking = "off"
        for entry in self.entries(scope="branch"):
            if entry["type"] == "thinking_level_change":
                thinking = entry["thinkingLevel"]
            elif entry["type"] == "model_change":
                model = f"{entry['provider']}/{entry['modelId']}"
            elif entry["type"] == "message" and entry["message"]["role"] == "assistant":
                message = entry["message"]
                model = f"{message['provider']}/{message['model']}"
        return model, thinking

    @property
    def model(self) -> str | None:
        return self._info.get("model") if self.online else self._settings[0]

    @property
    def thinking_level(self) -> str | None:
        return self._info.get("thinkingLevel") if self.online else self._settings[1]

    @property
    def context_usage(self) -> Record | None:
        return self._info.get("contextUsage")

    @property
    def activity(self) -> Record | None:
        return self._info.get("activity")

    @property
    def rex_block(self) -> str | None:
        return self._info.get("rexBlock")

    def _request(self, op: Literal["entries", "context"]):
        if self._peer is None:
            raise RuntimeError(f"Pi 会话 {self.id} 未在线，无法读取 {op}")
        return self._peer.request(op)

    def _leaf(self, entries: list[Record]) -> str | None:
        if self.online:
            return self._info["leafId"]
        return entries[-1]["id"] if entries else None

    @property
    def leaf_id(self) -> str | None:
        return self._info["leafId"] if self.online else self._leaf(self.entries())

    def entries(
        self,
        *,
        scope: Literal["tree", "branch"] = "tree",
        leaf: str | None = None,
    ) -> list[Record]:
        """Raw entries in file order; the header lives in `header`."""
        if self.file and self.file.is_file():
            data = [e for e in records(self.file) if e["type"] != "session"]
        else:
            data = self._request("entries")["entries"]
        if scope == "tree" and leaf is None:
            return data
        if scope != "branch":
            raise ValueError("entries 只支持 tree 或 branch；指定 leaf 时使用 branch")
        return _history.branch(data, self._leaf(data) if leaf is None else leaf)

    def entry(self, entry_id: str) -> Record:
        for entry in self.entries():
            if entry["id"] == entry_id:
                return entry
        raise KeyError(entry_id)

    def branches(self) -> list[Branch]:
        data = self.entries()
        return _history.branches(data, self._leaf(data))

    def compactions(self, *, leaf: str | None = None) -> list[Record]:
        path = self.entries(scope="branch", leaf=leaf)
        return [e for e in path if e["type"] == "compaction"]

    def tool_calls(
        self, name: str | None = None, *, leaf: str | None = None
    ) -> list[ToolCall]:
        return _history.tool_calls(self.entries(scope="branch", leaf=leaf), name)

    def usage(self) -> Record:
        """Pi /session totals across all branches, including compacted history."""
        return _history.usage(self.entries())

    def _view(
        self, scope: Scope, leaf: str | None, selected: set[str]
    ) -> tuple[list[Message], dict[str, str | None]]:
        parents = {}
        context = scope == "context"
        if context and self.online and leaf is None:
            projected = (
                (item["id"], msg)
                for item in self._request("context")
                for msg in item["messages"]
            )
        else:
            entries = self.entries(scope="branch" if context else scope, leaf=leaf)
            if scope == "tree":
                parents = {e["id"]: e["parentId"] for e in entries}
            projected = _history.project(entries, context=context)
        messages = [
            msg
            for key, data in projected
            if data["role"] in selected
            and (msg := _history.visible(key, data, context=context)) is not None
        ]
        return messages, parents

    def messages(
        self,
        *,
        role: Role = None,
        limit: int | None = None,
        scope: Scope = "branch",
        leaf: str | None = None,
        include_tools: bool = False,
    ) -> list[Message]:
        """Return the last `limit` matches in conversation order."""
        check_limit(limit)
        selected = roles(role, scope, include_tools or scope == "context")
        messages, _ = self._view(scope, leaf, selected)
        if limit is None:
            return messages
        return messages[-limit:] if limit else []

    def search(
        self,
        query: str,
        *,
        role: Role = None,
        scope: Scope = "branch",
        leaf: str | None = None,
        include_tools: bool = False,
        since: Time = None,
        until: Time = None,
        limit: int | None = 20,
    ) -> list[Hit]:
        """One hit per matching message, newest first. Dates filter message times."""
        return find(
            [self], query, role, scope, include_tools, since, until, limit, leaf=leaf
        )


@dataclass(frozen=True)
class Hit:
    session: Session
    message: Message
    snippet: str
    _messages: list[Message] = field(repr=False)
    _parents: dict[str, str | None] = field(repr=False)

    def __repr__(self) -> str:
        return f"Hit({self.session.id!r}, {self.entry_id!r}, {self.role!r}, {self.snippet!r})"

    @property
    def entry_id(self) -> str:
        return self.message.id

    @property
    def role(self) -> str:
        return self.message.role

    @property
    def text(self) -> str:
        return self.message.text

    @property
    def timestamp(self) -> datetime:
        return self.message.timestamp

    def around(self, before: int = 3, after: int = 3) -> list[Message]:
        """Include the hit and its neighbors, stopping at ambiguous tree forks."""
        if before < 0 or after < 0:
            raise ValueError("before 和 after 不能为负数")
        messages = self._messages
        if self._parents:
            children = {}
            for key, parent in self._parents.items():
                children[parent] = None if parent in children else key
            path = {self.entry_id}
            for links in (self._parents, children):
                cursor = self.entry_id
                while (cursor := links.get(cursor)) and cursor not in path:
                    path.add(cursor)
            messages = [msg for msg in messages if msg.id in path]
        i = messages.index(self.message)
        return messages[max(0, i - before) : i + after + 1]


def find(
    candidates: Iterable[Session],
    query: str,
    role: Role,
    scope: Scope,
    include_tools: bool,
    since: Time,
    until: Time,
    limit: int | None,
    *,
    leaf: str | None = None,
    skip_unreadable: bool = False,
) -> list[Hit]:
    if not query:
        raise ValueError("搜索词不能为空")
    check_limit(limit)
    start, end = time_range(since, until)
    wanted = roles(role, scope, include_tools)
    nearby = roles(None, scope, include_tools or bool(wanted & _OUTPUT))
    needle = query.casefold()
    hits = []
    for session in candidates:
        if len(hits) == limit:
            break
        try:
            messages, parents = session._view(scope, leaf, wanted | nearby)
        except (
            OSError,
            RuntimeError,
            LookupError,
            AttributeError,
            ValueError,
            TypeError,
            OverflowError,
        ):
            if skip_unreadable:
                continue
            raise
        for msg in reversed(messages):
            if msg.role not in wanted or not start <= msg.timestamp < end:
                continue
            offset = msg.text.casefold().find(needle)
            if offset >= 0:
                snippet = msg.text[max(0, offset - 50) : offset + len(query) + 70]
                hits.append(Hit(session, msg, snippet, messages, parents))
                if len(hits) == limit:
                    break
    return hits
