"""Awaitable access to the worker's persistent MCP connections."""

import asyncio

from . import _submit


async def server_info(server: str):
    return await asyncio.wrap_future(_submit("server_info", server))


async def search(query: str, *, server: str | None = None, limit: int = 5):
    return await asyncio.wrap_future(_submit("search", query, server, limit))


async def list_tools(server: str) -> list[dict]:
    return await asyncio.wrap_future(_submit("list_tools", server))


async def describe(server: str, tool: str):
    return await asyncio.wrap_future(_submit("describe", server, tool))


async def call(server: str, tool: str, args: dict):
    return await asyncio.wrap_future(_submit("call", server, tool, args))
