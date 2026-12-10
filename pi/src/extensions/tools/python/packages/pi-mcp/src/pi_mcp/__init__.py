"""Search, inspect and call the MCP servers configured for this Pi worker."""

_runtime = None


def _configure(servers, cwd, state_dir, event, inspect):
    global _runtime
    from ._runtime import Runtime

    _runtime = Runtime(servers, cwd, state_dir, event, inspect)


def _close():
    if _runtime is not None:
        _runtime.close()


def _submit(operation, *args):
    if _runtime is None:
        raise RuntimeError("No MCP servers configured for this worker")
    return _runtime.portal.start_task_soon(getattr(_runtime, operation), *args)


def _wait(operation, *args):
    future = _submit(operation, *args)
    try:
        return future.result()
    except BaseException:
        future.cancel()
        raise


def server_info(server: str):
    """Return discovery metadata from the current connection to a configured alias."""
    return _wait("server_info", server)


def search(query: str, *, server: str | None = None, limit: int = 5):
    return _wait("search", query, server, limit)


def list_tools(server: str) -> list[dict]:
    return _wait("list_tools", server)


def describe(server: str, tool: str):
    return _wait("describe", server, tool)


def call(server: str, tool: str, args: dict):
    return _wait("call", server, tool, args)


from . import aio as aio
