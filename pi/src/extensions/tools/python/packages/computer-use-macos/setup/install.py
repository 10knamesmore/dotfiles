"""Build and install PiPython Setup without launching the permission wizard."""

import ctypes
import filecmp
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SETUP = Path(__file__).resolve().parent
TOOLS = SETUP.parents[2]
APP = Path.home() / "Applications" / "PiPython Setup.app"
IDENTIFIER = "local.wanger.PiPythonSetup"
EXECUTABLE = "pipython-setup"
REGISTER = (
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/"
    "LaunchServices.framework/Support/lsregister"
)


def build(app: Path) -> None:
    subprocess.run(
        ["cargo", "build", "--locked", "--release", "--target-dir", "target"],
        cwd=SETUP,
        env={**os.environ, "MACOSX_DEPLOYMENT_TARGET": "15.0"},
        check=True,
    )
    contents = app / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    (contents / "Resources").mkdir()
    shutil.copy(SETUP / "target/release" / EXECUTABLE, contents / "MacOS" / EXECUTABLE)
    (contents / "Resources/python-tools").write_text(str(TOOLS), encoding="utf-8")
    with (contents / "Info.plist").open("wb") as file:
        plistlib.dump(
            {
                "CFBundleDevelopmentRegion": "zh_CN",
                "CFBundleExecutable": EXECUTABLE,
                "CFBundleIdentifier": IDENTIFIER,
                "CFBundleName": APP.stem,
                "CFBundlePackageType": "APPL",
                "CFBundleShortVersionString": "1.0",
                "CFBundleVersion": "1",
                "LSMinimumSystemVersion": "15.0",
                "NSPrincipalClass": "NSApplication",
            },
            file,
        )
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", app], check=True)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", app], check=True)


def install(app: Path) -> None:
    if not APP.is_symlink() and not APP.exists():
        app.rename(APP)
        return
    info = Path("Contents/Info.plist")
    tools = Path("Contents/Resources/python-tools")
    binary = Path("Contents/MacOS") / EXECUTABLE
    if (
        APP.is_symlink()
        or not (APP / info).is_file()
        or not (APP / tools).is_file()
        or plistlib.loads((APP / info).read_bytes()).get("CFBundleIdentifier")
        != IDENTIFIER
    ):
        raise SystemExit(
            f"无法确认 {APP} 由 PiPython Setup 安装程序管理，已保留原文件。"
        )
    if (
        os.access(APP / binary, os.X_OK)
        and all(
            filecmp.cmp(app / path, APP / path, shallow=False)
            for path in (info, tools, binary)
        )
        and subprocess.run(
            ["/usr/bin/codesign", "--verify", "--strict", APP], check=False
        ).returncode
        == 0
    ):
        return
    # RENAME_SWAP keeps the installed path usable until the replacement succeeds.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(app), os.fsencode(APP), 0x2):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), APP)


def main() -> None:
    if sys.platform != "darwin":
        raise SystemExit("PiPython Setup 仅支持 macOS。")
    APP.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=APP.parent) as staging:
        app = Path(staging) / APP.name
        build(app)
        install(app)
    subprocess.run([REGISTER, "-f", APP], check=True)
    print(f"PiPython Setup: {APP}")


if __name__ == "__main__":
    main()
