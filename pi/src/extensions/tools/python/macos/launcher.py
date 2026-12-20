"""Start one LaunchServices instance and hand it Pi's existing worker pipes."""

import json
import os
import secrets
import select
import signal
import socket
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from types import FrameType

import psutil
from app import APP, BINARY, PROJECT, has_graphic_access, installation_lock

BOOTSTRAP = Path(__file__).resolve().with_name("bootstrap.py")
STARTUP_SECONDS = 15


def watch_exit(queue: select.kqueue, pid: int) -> None:
    if pid <= 1:
        raise RuntimeError("PiPython 的父进程已退出。")
    event = select.kevent(
        pid,
        filter=select.KQ_FILTER_PROC,
        flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
        fflags=select.KQ_NOTE_EXIT,
    )
    queue.control([event], 0, 0)


def wait_readable(queue: select.kqueue, sock: socket.socket, seconds: int) -> None:
    events = queue.control(
        [select.kevent(sock, flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT)],
        1,
        seconds,
    )
    if not events:
        raise TimeoutError(f"{APP} 在 {seconds} 秒内没有响应。")
    if events[0].filter == select.KQ_FILTER_PROC:
        raise SystemExit(f"PiPython 启动中断，进程 {events[0].ident} 已退出。")


def accept_app(
    queue: select.kqueue, directory: Path, listener: socket.socket, token: str
) -> tuple[socket.socket, int]:
    address = str(directory / "start")
    listener.bind(address)
    listener.listen(1)
    subprocess.run(
        [
            "/usr/bin/open",
            "-gn",
            APP,
            "--env",
            f"__PYVENV_LAUNCHER__={sys.executable}",
            "--stderr",
            directory / "bootstrap.log",
            "--args",
            "-B",
            "-u",
            BOOTSTRAP,
            address,
            token,
        ],
        check=True,
        timeout=STARTUP_SECONDS,
        stdout=subprocess.DEVNULL,
    )
    wait_readable(queue, listener, STARTUP_SECONDS)
    connection, _ = listener.accept()
    try:
        connection.settimeout(STARTUP_SECONDS)
        # Darwin <sys/un.h>: SOL_LOCAL, LOCAL_PEERPID. Never trust a PID
        # supplied by the client when sending credentials or killing a group.
        pid = connection.getsockopt(0, 2)
        if (
            connection.recv(len(token), socket.MSG_WAITALL) != token.encode()
            or os.getpgid(pid) != pid
            or Path(psutil.Process(pid).exe()) != APP / BINARY
        ):
            raise RuntimeError("PiPython 启动标识、进程组或解释器路径不匹配。")
        watch_exit(queue, pid)
        return connection, pid
    except BaseException:
        connection.close()
        raise


def start_app(queue: select.kqueue) -> tuple[socket.socket, int]:
    # Darwin bounds sun_path to 104 bytes; TMPDIR can exceed that.
    with tempfile.TemporaryDirectory(prefix="pipy-", dir="/tmp") as tmp:
        directory = Path(tmp)
        token = secrets.token_hex(16)
        try:
            with socket.socket(socket.AF_UNIX) as listener:
                return accept_app(queue, directory, listener, token)
        except BaseException:
            # A stalled interpreter may never reach connect(). Only the
            # instance launched with this single-use token belongs to us.
            for process in psutil.process_iter(["name"]):
                if process.info["name"] != BINARY.name:
                    continue
                try:
                    if Path(process.exe()) != APP / BINARY:
                        continue
                    if process.cmdline()[-1:] == [token]:
                        process.kill()
                except psutil.NoSuchProcess, psutil.AccessDenied:
                    continue
            log = directory / "bootstrap.log"
            if log.is_file():
                sys.stderr.write(log.read_text(errors="replace"))
            raise


def handoff(
    queue: select.kqueue, connection: socket.socket, action: str
) -> dict[str, bool] | None:
    worker = action == "worker"
    descriptors = [2, 1, 3, 4, 5, 6] if worker else [2]
    socket.send_fds(connection, [b"F"], descriptors)
    payload: dict[str, object] = {"action": action, "version": sys.version}
    if worker:
        payload.update(
            cwd=os.getcwd(),
            env=dict(os.environ),
            path=sys.path,
            dont_write_bytecode=sys.dont_write_bytecode,
        )
    connection.sendall((json.dumps(payload) + "\n").encode())
    if worker:
        for fd in (3, 4, 5, 6):
            os.close(fd)
        return None
    wait_readable(queue, connection, STARTUP_SECONDS if action == "check" else 120)
    with connection.makefile("rb") as response:
        return json.load(response)


def cancel(signum: int, _frame: FrameType | None) -> None:
    raise SystemExit(128 + signum)


def launch(action: str) -> dict[str, bool] | None:
    if not (APP / BINARY).is_file():
        raise RuntimeError(f"找不到 {APP}，请先运行 macos/install.py。")
    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGHUP, cancel)
    worker = action == "worker"
    with installation_lock(), closing(select.kqueue()) as queue:
        parent = os.getppid()
        watch_exit(queue, parent)
        if worker:
            # Pi kills uv's group before it knows the worker PID. Stay outside
            # that group and reap the app on either uv's or Pi's disappearance.
            watch_exit(queue, psutil.Process(parent).ppid())
        connection, pid = start_app(queue)
        try:
            with connection:
                result = handoff(queue, connection, action)
            events = queue.control(None, 1, None if worker else STARTUP_SECONDS)
            if not events:
                raise TimeoutError("PiPython 诊断进程未按时结束。")
            if events[0].ident != pid:
                raise SystemExit(
                    f"父进程 {events[0].ident} 已退出，停止 PiPython {pid}。"
                )
            return result
        except BaseException:
            try:
                os.killpg(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            raise


def main() -> None:
    if not has_graphic_access():
        print("当前登录会话无法访问桌面，Computer Use 不可用。", file=sys.stderr)
        os.execv(sys.executable, [sys.executable, "-u", PROJECT / "worker.py"])
    os.setpgid(0, 0)
    launch("worker")


if __name__ == "__main__":
    main()
