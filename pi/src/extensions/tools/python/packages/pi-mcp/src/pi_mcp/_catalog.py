import re
import sqlite3
from collections.abc import Iterator

import regex


def tokens(text: str) -> Iterator[str]:
    text = re.sub(r"([A-Z])([A-Z][a-z])", r"\1 \2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text).casefold()
    for han, word in regex.findall(
        r"(\p{Han}+)|([\p{L}\p{N}--\p{Han}]+)", text, regex.V1
    ):
        if len(han) > 1:
            yield from (han[i : i + 2] for i in range(len(han) - 1))
        else:
            yield han or word


def parameters(schema) -> Iterator[str]:
    if isinstance(schema, dict):
        properties = schema.get("properties")
        if isinstance(properties, dict):
            yield from properties
        for child in schema.values():
            yield from parameters(child)
    elif isinstance(schema, list):
        for child in schema:
            yield from parameters(child)


class Catalog:
    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("""CREATE VIRTUAL TABLE tools USING fts5(
            server UNINDEXED, tool UNINDEXED, name, description, parameters, alias, purpose, server_description
        )""")
        self.definitions = {}

    def replace(self, server, tools, purpose="", description=""):
        definitions = {tool.name: tool for tool in tools}
        with self.db:
            self.db.execute("DELETE FROM tools WHERE server = ?", (server,))
            for name, tool in definitions.items():
                fields = (
                    name,
                    tool.description or "",
                    " ".join(parameters(tool.input_schema)),
                    server,
                    purpose,
                    description,
                )
                self.db.execute(
                    "INSERT INTO tools VALUES (?,?,?,?,?,?,?,?)",
                    (server, name, *(" ".join(tokens(field)) for field in fields)),
                )
        self.definitions[server] = definitions

    def search(self, query, servers, limit):
        if limit < 1:
            raise ValueError("limit must be positive")
        terms = " OR ".join(f'"{term}"' for term in dict.fromkeys(tokens(query)))
        if not terms or not servers:
            return []
        marks = ",".join("?" for _ in servers)
        rows = self.db.execute(
            f"""SELECT server, tool FROM tools WHERE tools MATCH ? AND server IN ({marks})
            ORDER BY bm25(tools,0,0,6,2,1,0.5,0.5,0.25), server, tool LIMIT ?""",
            (terms, *servers, limit),
        )
        return [
            {
                "server": server,
                "tool": name,
                "description": (self.definitions[server][name].description or "")[:240],
            }
            for server, name in rows
        ]
