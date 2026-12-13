"""MCP sessions and their shared tool catalog, all confined to one worker loop."""

import asyncio
import logging
import os
from contextlib import AsyncExitStack, ExitStack

import mcp_types as types
from anyio.from_thread import start_blocking_portal
from mcp import Client
from mcp.shared.exceptions import MCPError

from . import _transport
from ._catalog import Catalog
from ._inspection import collect_results, observe_discovery


def error_text(exc):
    if isinstance(exc, BaseExceptionGroup):
        return "; ".join(dict.fromkeys(error_text(e) for e in exc.exceptions))
    return str(exc) or type(exc).__name__


def tool_definition(tool: types.Tool) -> dict:
    return tool.model_dump(mode="json", by_alias=True, exclude_none=True)


class Server:
    def __init__(self, alias, config, runtime):
        self.alias = alias
        self.config = config
        self.runtime = runtime
        self.client = None
        self.refresh = None
        self.revision = 0
        self.indexed_revision = -1
        self.start()

    def start(self):
        self.awaiting_auth = False
        self.ready = asyncio.Event()
        self.disconnected = asyncio.Event()
        self.status("connecting")
        self.task = asyncio.create_task(self.connect())

    def status(self, phase, **fields):
        self.phase = phase
        self.progress = {
            "type": "mcp_status",
            "server": self.alias,
            "phase": phase,
            **fields,
        }
        self.runtime.event(self.progress)

    def auth_progress(self, waiting):
        self.runtime.event(
            {**self.progress, "phase": "auth"} if waiting else self.progress
        )
        self.awaiting_auth = waiting

    async def notification(self, message):
        if isinstance(message, types.ToolListChangedNotification):
            self.revision += 1

    async def connect(self):
        try:
            async with AsyncExitStack() as stack:
                config = self.config
                if "command" in config:
                    transport = _transport.stdio(
                        config,
                        self.runtime.cwd,
                        self.runtime.event,
                        self.disconnected,
                        self.runtime.stderr,
                    )
                else:
                    transport = _transport.http(
                        self.alias, config, self.auth_progress, self.runtime.state_dir
                    )
                client = Client(
                    observe_discovery(transport) if self.runtime.inspect else transport,
                    mode=config.get("mode", "auto"),
                    message_handler=self.notification,
                    cache=None,
                    read_timeout_seconds=330 if "oauth" in config else 30,
                )
                with collect_results() as handshake:
                    await stack.enter_async_context(client)
                self.client = client
                self.status(
                    "listing",
                    protocolVersion=client.protocol_version,
                    handshake=handshake[-1] if handshake else None,
                )
                caps = client.server_capabilities
                if (
                    caps.tools
                    and caps.tools.list_changed
                    and client.protocol_version >= "2026-07-28"
                ):
                    subscription = await stack.enter_async_context(
                        client.listen(tools_list_changed=True)
                    )

                    async def watch():
                        try:
                            async for _ in subscription:
                                self.revision += 1
                        finally:
                            self.disconnected.set()

                    watcher = asyncio.create_task(watch())
                    stack.push_async_callback(cancel_task, watcher)
                await self.load_tools()
                self.ready.set()
                await self.disconnected.wait()
                raise ConnectionError("Connection closed")
        except Exception as exc:  # noqa: BLE001 — a failed server has its own discovery result.
            self.status("failed", error=f"{self.phase}: {error_text(exc)}"[:500])
        finally:
            self.client = None
            if self.refresh is not None:
                await cancel_task(self.refresh)
                self.refresh = None
            self.runtime.catalog.replace(self.alias, [])
            self.ready.set()

    async def load_tools(self):
        revision = self.revision
        tools = []
        with collect_results() as pages:
            if self.client.server_capabilities.tools is not None:
                cursor = None
                while True:
                    page = await self.client.list_tools(cursor=cursor)
                    tools.extend(page.tools)
                    cursor = page.next_cursor
                    if cursor is None:
                        break
        info = self.client.server_info
        self.runtime.catalog.replace(
            self.alias,
            tools,
            self.config.get("description", ""),
            (info.description or "") if info else "",
        )
        self.indexed_revision = revision
        results = [page["result"] for page in pages]
        accepted = {tool.name for tool in tools}
        self.status(
            "ready",
            count=len(tools),
            pages=results,
            excluded=[
                tool["name"]
                for page in results
                for tool in page["tools"]
                if tool["name"] not in accepted
            ],
        )

    async def connected_client(self, *, targeted):
        if targeted:
            if self.task.done():
                self.start()
            await self.ready.wait()
        if self.phase != "ready" or self.client is None:
            raise ConnectionError(
                self.progress.get("error")
                or ("auth" if self.awaiting_auth else self.phase)
            )
        return self.client

    async def catalog_ready(self, *, targeted):
        client = await self.connected_client(targeted=targeted)
        while self.indexed_revision != self.revision:
            if self.refresh is None or self.refresh.done():
                self.refresh = asyncio.create_task(self.load_tools())
            try:
                await asyncio.shield(self.refresh)
            except MCPError as exc:
                if exc.code == types.CONNECTION_CLOSED:
                    self.disconnected.set()
                raise
        return client


async def cancel_task(task):
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


class Runtime:
    def __init__(self, configs, cwd, state_dir, event, inspect):
        self.cwd = cwd
        self.state_dir = state_dir
        self.event = event
        self.inspect = inspect
        with ExitStack() as resources:
            self.stderr = resources.enter_context(os.fdopen(os.dup(2), "w"))
            # Keep background transport diagnostics out of a concurrently printing cell.
            logger = logging.getLogger("mcp")
            handler = logging.StreamHandler(self.stderr)
            handler.setLevel(logging.WARNING)
            resources.callback(logger.removeHandler, handler)
            resources.callback(setattr, logger, "propagate", logger.propagate)
            logger.addHandler(handler)
            logger.propagate = False
            self.portal = resources.enter_context(start_blocking_portal(name="pi-mcp"))
            self.portal.call(self.start_servers, configs)
            resources.callback(self.portal.call, self.stop_servers)
            self.resources = resources.pop_all()

    def start_servers(self, configs):
        self.catalog = Catalog()
        self.servers = {
            name: Server(name, config, self) for name, config in configs.items()
        }

    async def stop_servers(self):
        await asyncio.gather(*(cancel_task(s.task) for s in self.servers.values()))
        self.catalog.db.close()

    def close(self):
        self.resources.close()

    async def server_info(self, server):
        client = await self.servers[server].connected_client(targeted=True)
        metadata = {
            "protocolVersion": client.protocol_version,
            "capabilities": client.server_capabilities.model_dump(
                mode="json", by_alias=True, exclude_none=True
            ),
        }
        if client.server_info is not None:
            metadata["serverInfo"] = client.server_info.model_dump(
                mode="json", by_alias=True, exclude_none=True
            )
        if client.instructions is not None:
            metadata["instructions"] = client.instructions
        return metadata

    async def search(self, query, server, limit):
        servers = (
            [self.servers[server]]
            if server is not None
            else list(self.servers.values())
        )
        outcomes = await asyncio.gather(
            *(s.catalog_ready(targeted=server is not None) for s in servers),
            return_exceptions=True,
        )
        available, errors = [], {}
        for s, outcome in zip(servers, outcomes):
            if isinstance(outcome, BaseException):
                errors[s.alias] = error_text(outcome)
            else:
                available.append(s.alias)
        return {
            "matches": self.catalog.search(query, available, limit),
            "errors": errors,
        }

    async def list_tools(self, server):
        await self.servers[server].catalog_ready(targeted=True)
        return [
            tool_definition(tool) for tool in self.catalog.definitions[server].values()
        ]

    async def describe(self, server, tool):
        await self.servers[server].catalog_ready(targeted=True)
        return tool_definition(self.catalog.definitions[server][tool])

    async def call(self, server, tool, args):
        connection = self.servers[server]
        client = await connection.catalog_ready(targeted=True)
        try:
            result = await client.call_tool(tool, args)
        except MCPError as exc:
            if exc.code == types.CONNECTION_CLOSED:
                connection.disconnected.set()
            raise
        return result.model_dump(mode="json", by_alias=True, exclude_none=True)
