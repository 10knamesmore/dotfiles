"""Observe discovery results before the MCP SDK validates and filters their fields."""

from contextlib import ExitStack, asynccontextmanager, contextmanager
from contextvars import ContextVar

import mcp_types as types
from anyio.abc import ObjectReceiveStream, ObjectSendStream
from mcp.shared.dispatcher import coerce_request_id

_collector = ContextVar("pi_mcp_discovery_results", default=None)


@contextmanager
def collect_results():
    results = []
    with ExitStack() as scope:
        scope.callback(_collector.reset, _collector.set((results, scope)))
        yield results


@asynccontextmanager
async def observe_discovery(transport):
    pending = {}
    async with transport as (reader, writer):

        class Requests(ObjectSendStream):
            async def send(self, item):
                message = item.message
                collector = _collector.get()
                if (
                    collector is not None
                    and isinstance(message, types.JSONRPCRequest)
                    and message.method
                    in ("initialize", "server/discover", "tools/list")
                ):
                    results, scope = collector
                    key = coerce_request_id(message.id)
                    pending[key] = (message.method, results)
                    # A cancelled or timed-out request can leave without a response.
                    scope.callback(pending.pop, key, None)
                await writer.send(item)

            async def aclose(self):
                await writer.aclose()

        class Responses(ObjectReceiveStream):
            @property
            def last_context(self):
                return getattr(reader, "last_context", None)

            async def receive(self):
                item = await reader.receive()
                message = getattr(item, "message", None)
                if isinstance(message, (types.JSONRPCResponse, types.JSONRPCError)):
                    request = pending.pop(coerce_request_id(message.id), None)
                    if request and isinstance(message, types.JSONRPCResponse):
                        method, results = request
                        results.append({"method": method, "result": message.result})
                return item

            async def aclose(self):
                await reader.aclose()

        yield Responses(), Requests()
