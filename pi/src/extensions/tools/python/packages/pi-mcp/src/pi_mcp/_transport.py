import hashlib
import logging
import os
import re
import signal
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import anyio
import httpx2
import mcp_types
from anyio.streams.text import TextReceiveStream
from mcp.client.stdio import get_default_environment
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.message import SessionMessage


def expand(value):
    return re.sub(r"\$\{([A-Za-z_]\w*)\}", lambda m: os.environ[m[1]], value)


@asynccontextmanager
async def stdio(config, cwd, event, disconnected, stderr):
    """Expose SDK transport streams and register the subprocess group with Pi."""
    process = await anyio.open_process(
        [config["command"], *config.get("args", ())],
        cwd=config.get("cwd", cwd),
        start_new_session=True,
        stderr=stderr,
        env=get_default_environment()
        | {k: expand(v) for k, v in config.get("env", {}).items()},
    )
    ownership = {
        "type": "process_ownership",
        "kind": "mcp",
        "id": str(process.pid),
        "pid": process.pid,
    }
    event({**ownership, "action": "opened"})
    incoming, reader = anyio.create_memory_object_stream(0)
    writer, outgoing = anyio.create_memory_object_stream(0)

    async def read():
        buffered = ""
        try:
            async for chunk in TextReceiveStream(process.stdout):
                *lines, buffered = (buffered + chunk).split("\n")
                for line in lines:
                    message = mcp_types.jsonrpc_message_adapter.validate_json(
                        line, by_name=False
                    )
                    await incoming.send(SessionMessage(message))
        finally:
            disconnected.set()
            incoming.close()

    async def write():
        async for item in outgoing:
            data = item.message.model_dump_json(by_alias=True, exclude_unset=True)
            await process.stdin.send((data + "\n").encode())

    try:
        async with anyio.create_task_group() as group:
            group.start_soon(read)
            group.start_soon(write)
            try:
                yield reader, writer
            finally:
                group.cancel_scope.cancel()
    finally:
        with anyio.CancelScope(shield=True):
            reader.close()
            writer.close()
            outgoing.close()
            await process.stdin.aclose()
            with anyio.move_on_after(0.4):
                await process.wait()
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            await process.aclose()
            event({**ownership, "action": "closed"})


def oauth_provider(alias, config, status, state_dir):
    from fastmcp.client.auth.oauth import OAuth
    from key_value.aio._utils.sanitization import AlwaysHashStrategy
    from key_value.aio.stores.filetree import FileTreeStore

    logging.getLogger("fastmcp.client.auth.oauth").setLevel(logging.WARNING)

    class BrowserOAuth(OAuth):
        async def redirect_handler(self, authorization_url):
            status(True)
            try:
                await super().redirect_handler(authorization_url)
            except BaseException:
                status(False)
                raise

        async def callback_handler(self):
            try:
                return await super().callback_handler()
            finally:
                status(False)

    options = config["oauth"]
    directory = Path(state_dir) / hashlib.sha256(alias.encode()).hexdigest()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    return BrowserOAuth(
        config["url"],
        client_name="Pi Python",
        token_storage=FileTreeStore(
            data_directory=directory, key_sanitization_strategy=AlwaysHashStrategy()
        ),
        scopes=options.get("scopes"),
        callback_port=options.get("callbackPort"),
        client_id=options.get("clientId"),
        issuer=options.get("issuer"),
        client_secret=expand(options["clientSecret"])
        if "clientSecret" in options
        else None,
    )


@asynccontextmanager
async def http(alias, config, status, state_dir):
    auth = (
        oauth_provider(alias, config, status, state_dir) if "oauth" in config else None
    )
    headers = {k: expand(v) for k, v in config.get("headers", {}).items()}
    async with (
        httpx2.AsyncClient(
            headers=headers, auth=auth, timeout=httpx2.Timeout(30, read=300)
        ) as http_client,
        streamable_http_client(config["url"], http_client=http_client) as streams,
    ):
        yield streams
