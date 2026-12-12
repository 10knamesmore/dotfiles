"""Install the uv interpreter as a signed, stable LaunchServices identity."""

import ctypes
import hashlib
import os
import plistlib
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

from app import APP, BINARY, BUNDLE_ID, PROJECT, installation_lock

INFO = Path("Contents/Info.plist")
MANIFEST = Path("Contents/Resources/interpreter.sha256")
PLIST = plistlib.dumps(
    {
        "CFBundleExecutable": BINARY.name,
        "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleName": "PiPython",
        "CFBundlePackageType": "APPL",
        "CFBundleVersion": "1",
        "LSUIElement": True,
    }
)


def interpreter_files() -> dict[Path, Path]:
    executable = Path(sys.executable).resolve()
    if not Path(sys.prefix).samefile(PROJECT / ".venv"):
        raise SystemExit(
            "请在 Python 扩展目录运行 uv run --no-sync -- python macos/install.py"
        )
    files = {BINARY: executable}
    dependencies = subprocess.check_output(
        ["/usr/bin/otool", "-L", executable], text=True
    )
    for line in dependencies.splitlines()[1:]:
        dependency = line.strip().split(" (compatibility version")[0]
        if dependency.startswith("@rpath/libpython"):
            name = Path(dependency).name
            files[Path("Contents/lib") / name] = executable.parents[1] / "lib" / name
        elif not dependency.startswith(("/System/", "/usr/lib/")):
            raise SystemExit(f"PiPython 不支持此解释器依赖：{dependency}")
    return files


def check_ownership(path: Path) -> None:
    if not path.is_symlink() and not path.exists():
        return
    if (
        not path.is_symlink()
        and (path / INFO).is_file()
        and (path / MANIFEST).is_file()
        and plistlib.loads((path / INFO).read_bytes()).get("CFBundleIdentifier")
        == BUNDLE_ID
    ):
        return
    raise SystemExit(f"无法确认 {path} 由 PiPython 安装程序管理，已保留原文件。")


def current(manifest: str) -> bool:
    check_ownership(APP)
    return (
        APP.exists()
        and (APP / INFO).read_bytes() == PLIST
        and (APP / MANIFEST).read_text() == manifest
        and os.access(APP / BINARY, os.X_OK)
        and not subprocess.run(
            ["/usr/bin/codesign", "--verify", "--strict", APP],
            stderr=subprocess.DEVNULL,
            check=False,
        ).returncode
    )


def build(bundle: Path, files: dict[Path, Path], manifest: str) -> None:
    for relative, source in files.items():
        target = bundle / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(source, target)
    (bundle / INFO).write_bytes(PLIST)
    (bundle / MANIFEST).parent.mkdir()
    (bundle / MANIFEST).write_text(manifest)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", bundle], check=True)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", bundle], check=True)

    # Validate the relocated interpreter against uv's stdlib and virtualenv.
    version = subprocess.check_output(
        [
            bundle / BINARY,
            "-B",
            "-c",
            (
                "import os, sys, sysconfig; "
                "print(sys.version, sys.prefix, os.path.realpath(sys.base_prefix), "
                "sysconfig.get_config_var('SOABI'))"
            ),
        ],
        env={**os.environ, "__PYVENV_LAUNCHER__": sys.executable},
        text=True,
    )
    expected = (
        f"{sys.version} {sys.prefix} {Path(sys.base_prefix).resolve()} "
        f"{sysconfig.get_config_var('SOABI')}\n"
    )
    if version != expected:
        raise SystemExit(f"PiPython 与 uv 环境不匹配：{version!r}，预期 {expected!r}")


def install() -> None:
    files = interpreter_files()
    # Signing rewrites the Mach-O executable. Seal its *source* digest with
    # the bundle so a second install needs neither a staging copy nor a re-sign.
    manifest = ""
    for relative, source in files.items():
        with source.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        manifest += f"{digest}  {relative}\n"
    APP.parent.mkdir(exist_ok=True)
    with installation_lock():
        if current(manifest):
            print(f"{APP} 已是当前版本。")
            return
    with (
        installation_lock(replace=True),
        tempfile.TemporaryDirectory(dir=APP.parent) as tmp,
    ):
        if current(manifest):
            return
        bundle = Path(tmp) / APP.name
        build(bundle, files, manifest)
        if APP.exists():
            backup = APP.with_name(".PiPython.previous")
            check_ownership(backup)
            if backup.exists():
                backup.rename(Path(tmp) / "expired")
            bundle.rename(backup)
            # renamex_np(RENAME_SWAP) keeps the installed path usable atomically.
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.renamex_np(os.fsencode(backup), os.fsencode(APP), 2):
                error = ctypes.get_errno()
                raise OSError(error, os.strerror(error))
            print(f"上一个版本保存在 {backup}。请重新检查控制与录屏权限。")
        else:
            bundle.rename(APP)
    print(f"已安装 {APP}")


if __name__ == "__main__":
    install()
