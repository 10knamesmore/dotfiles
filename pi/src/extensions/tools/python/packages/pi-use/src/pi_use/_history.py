"""Pi entry trees, context projection and usage accounting."""

from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime

from ._runtime import Record


def instant(value: str | float) -> datetime:
    if isinstance(value, str):
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo else parsed.astimezone()
    return datetime.fromtimestamp(value / 1000, UTC)


def branch(entries: list[Record], leaf: str | None) -> list[Record]:
    by_id = {e["id"]: e for e in entries}
    path = []
    while leaf is not None:
        entry = by_id.pop(leaf)
        path.append(entry)
        leaf = entry["parentId"]
    path.reverse()
    return path


@dataclass(frozen=True)
class Branch:
    leaf_id: str
    active: bool
    timestamp: datetime
    label: str | None


def branches(entries: list[Record], active: str | None) -> list[Branch]:
    parents = {e["parentId"] for e in entries}
    labels = {e["targetId"]: e.get("label") for e in entries if e["type"] == "label"}
    return [
        Branch(e["id"], e["id"] == active, instant(e["timestamp"]), labels.get(e["id"]))
        for e in entries
        if e["id"] not in parents or e["id"] == active
    ]


def _context_entries(path: list[Record]) -> list[Record]:
    for i in reversed(range(len(path))):
        latest = path[i]
        if latest["type"] == "compaction":
            kept = latest["firstKeptEntryId"]
            start = next((j for j in range(i) if path[j]["id"] == kept), i)
            # A retained range can straddle an older compaction. Pi projects
            # only the newest checkpoint, even when the older entry survives.
            return [
                latest,
                *(e for e in path[start:i] if e["type"] != "compaction"),
                *path[i + 1 :],
            ]
    return path


def _message(entry: Record) -> Record | None:
    kind = entry["type"]
    if kind == "message":
        return entry["message"]
    if kind not in {"compaction", "branch_summary", "custom_message"}:
        return None
    timestamp = round(instant(entry["timestamp"]).timestamp() * 1000)
    if kind == "custom_message":
        return {
            "role": "custom",
            "customType": entry["customType"],
            "display": entry["display"],
            "content": entry["content"],
            "details": entry.get("details"),
            "timestamp": timestamp,
        }
    if kind == "compaction":
        extra = {"role": "compactionSummary", "tokensBefore": entry["tokensBefore"]}
    elif entry.get("summary"):
        extra = {"role": "branchSummary", "fromId": entry["fromId"]}
    else:
        return None
    return {**extra, "summary": entry["summary"], "timestamp": timestamp}


def project(entries: list[Record], *, context: bool) -> Iterator[tuple[str, Record]]:
    edits = {}
    if context:
        entries = _context_entries(entries)
        edits = {e["targetId"]: e for e in entries if e["type"] == "context_edit"}
    for entry in entries:
        message = _message(entry)
        if message is None:
            continue
        if edit := edits.get(entry["id"]):
            replacement = edit["replacement"]
            if replacement is None:
                continue
            content = replacement["content"]
            if isinstance(content, str) and message["role"] in {
                "assistant",
                "toolResult",
            }:
                content = [{"type": "text", "text": content}]
            message = {**message, "content": content}
        yield entry["id"], message


def text(message: Record) -> str:
    if message["role"] == "bashExecution":
        return f"{message['command']}\n{message['output']}"
    if message["role"] in {"branchSummary", "compactionSummary"}:
        return message["summary"]
    content = message.get("content") or []
    if isinstance(content, str):
        return content
    return "\n".join(block["text"] for block in content if block["type"] == "text")


@dataclass(frozen=True)
class Message:
    """A visible message and the ID of its source entry."""

    id: str
    role: str
    timestamp: datetime
    text: str = field(repr=False)
    data: Record = field(repr=False)

    def __repr__(self) -> str:
        return f"Message({self.id!r}, {self.role!r}, {self.text[:120]!r})"


def visible(entry_id: str, message: Record, *, context: bool) -> Message | None:
    role = message["role"]
    if role == "system" or (role == "custom" and not message.get("display")):
        return None
    if context and role == "bashExecution" and message.get("excludeFromContext"):
        return None
    if isinstance(message.get("content"), list):
        blocks = [
            block
            for block in message["content"]
            if block["type"] in {"text", "image", "toolCall"}
        ]
        message = {**message, "content": blocks}
    body = text(message)
    if not isinstance(body, str):
        raise TypeError(f"无效的消息正文：{entry_id}")
    if role == "assistant" and not body and not context:
        return None
    return Message(entry_id, role, instant(message["timestamp"]), body, message)


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    entry_id: str
    timestamp: datetime
    arguments: Record = field(repr=False)
    result_id: str | None = None
    result: Record | None = field(default=None, repr=False)

    @property
    def is_error(self) -> bool | None:
        return self.result["isError"] if self.result else None

    @property
    def output(self) -> str | None:
        return text(self.result) if self.result else None

    @property
    def usage(self) -> Record | None:
        """Nested model usage reported by the tool itself."""
        return self.result.get("usage") if self.result else None


def tool_calls(path: list[Record], name: str | None) -> list[ToolCall]:
    calls = []
    pending = {}
    for entry in path:
        if entry["type"] != "message":
            continue
        message = entry["message"]
        if message["role"] == "assistant":
            for block in message.get("content") or []:
                if block["type"] != "toolCall" or (name and block["name"] != name):
                    continue
                key = block["id"]
                pending[key] = len(calls)
                calls.append(
                    ToolCall(
                        key,
                        block["name"],
                        entry["id"],
                        instant(message["timestamp"]),
                        block["arguments"],
                    )
                )
        elif message["role"] == "toolResult":
            index = pending.pop(message["toolCallId"], None)
            if index is not None:
                calls[index] = replace(
                    calls[index], result_id=entry["id"], result=message
                )
    return calls


def usage(entries: list[Record]) -> Record:
    tokens = dict.fromkeys(("input", "output", "cacheRead", "cacheWrite"), 0)
    cost = 0.0
    for entry in entries:
        if entry["type"] == "message":
            source = entry["message"]
            if source["role"] not in {"assistant", "toolResult"}:
                continue
        elif entry["type"] in {"compaction", "branch_summary", "usage"}:
            source = entry
        else:
            continue
        if report := source.get("usage"):
            for key in tokens:
                tokens[key] += report[key]
            cost += report["cost"]["total"]
    return {**tokens, "totalTokens": sum(tokens.values()), "cost": cost}
