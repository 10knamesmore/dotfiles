"""LaunchServices entry point, executed on the PiPython main thread."""

import fcntl
import json
import os
import runpy
import socket
import sys
from pathlib import Path


def main() -> None:
    address, token = sys.argv[1:]
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(15)
        connection.connect(address)
        connection.sendall(token.encode())
        marker, received, flags, _ = socket.recv_fds(connection, 1, 6)
        if marker != b"F" or flags & socket.MSG_CTRUNC:
            raise RuntimeError("PiPython 未收到完整的文件描述符。")
        with connection.makefile("rb") as stream:
            payload = json.loads(stream.readline())
        action = payload["action"]
        # Both the connection and received descriptors may occupy slots 3–6.
        copies = [fcntl.fcntl(fd, fcntl.F_DUPFD_CLOEXEC, 7) for fd in received]
        for fd in received:
            os.close(fd)
        log_fd = copies.pop(0)
        os.dup2(log_fd, 2)
        os.close(log_fd)
        if payload["version"] != sys.version:
            raise SystemExit(
                "PiPython 与 uv 的解释器版本不符，请重新运行 macos/install.py。"
            )
        if action != "worker":
            from permissions import probe

            connection.sendall(json.dumps(probe(action)).encode())
            # Keep the exit event behind the reply, even for a very fast probe.
            connection.shutdown(socket.SHUT_WR)
            connection.recv(1)
            return

    for source, target in zip(copies, (1, 3, 4, 5, 6), strict=True):
        os.dup2(source, target, inheritable=target < 3)
        os.close(source)
    os.chdir(payload["cwd"])
    os.environ.clear()
    os.environ.update(payload["env"])
    worker = Path(__file__).resolve().parents[1] / "worker.py"
    sys.path[:] = payload["path"]
    if not sys.flags.safe_path:
        sys.path[0] = str(worker.parent)
    sys.dont_write_bytecode = payload["dont_write_bytecode"]
    sys.orig_argv[:] = [sys.executable, "-u", str(worker)]
    sys.argv[:] = [str(worker)]
    runpy.run_path(str(worker), run_name="__main__")


if __name__ == "__main__":
    main()
