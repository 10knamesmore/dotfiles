"""Run permission checks and explicit requests inside the installed PiPython."""

import argparse
import ctypes
import json
import os
import subprocess
from ctypes import c_void_p

from app import APP, has_graphic_access
from launcher import launch


def prompt_accessibility(ax: ctypes.CDLL) -> None:
    cf = ctypes.CDLL(
        "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
    )
    key = c_void_p.in_dll(ax, "kAXTrustedCheckOptionPrompt")
    value = c_void_p.in_dll(cf, "kCFBooleanTrue")
    cf.CFDictionaryCreate.restype = c_void_p
    options = cf.CFDictionaryCreate(
        None, ctypes.byref(key), ctypes.byref(value), 1, None, None
    )
    try:
        ax.AXIsProcessTrustedWithOptions(c_void_p(options))
    finally:
        cf.CFRelease(c_void_p(options))


def probe(action: str) -> dict[str, bool]:
    """Called only in the LaunchServices instance. Requests need a fresh recheck."""
    ax = ctypes.CDLL(
        "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
    )
    cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    ax.AXIsProcessTrusted.restype = ctypes.c_bool
    cg.CGPreflightPostEventAccess.restype = ctypes.c_bool
    cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
    status = {
        "ax": ax.AXIsProcessTrusted(),
        "post": cg.CGPreflightPostEventAccess(),
        "screen": cg.CGPreflightScreenCaptureAccess(),
    }
    if action == "control" and not (status["ax"] and status["post"]):
        if not status["ax"]:
            prompt_accessibility(ax)
        else:
            cg.CGRequestPostEventAccess()
        pane = "Accessibility"
    elif action == "screen" and not status["screen"]:
        cg.CGRequestScreenCaptureAccess()
        pane = "ScreenCapture"
    else:
        return status

    subprocess.run(["/usr/bin/open", "-R", APP], check=True)
    url = f"x-apple.systempreferences:com.apple.preference.security?Privacy_{pane}"
    subprocess.run(["/usr/bin/open", url], check=True)
    return status


def main() -> None:
    parser = argparse.ArgumentParser(description="打开 PiPython Setup 或检查系统权限。")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="只读检查，不弹出授权提示。")
    mode.add_argument("--request", choices=["control", "screen"], help="请求指定权限。")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出检查结果。")
    args = parser.parse_args()
    if args.json and not args.check:
        parser.error("--json 需与 --check 一起使用。")
    if not has_graphic_access():
        raise SystemExit("当前会话无法访问桌面，请在已登录的 macOS 图形会话中操作。")
    if not args.check and not args.request:
        os.execv("/usr/bin/open", ["open", APP.with_name("PiPython Setup.app")])
    status = launch(args.request or "check")
    if args.check and status is not None:
        if args.json:
            print(json.dumps({**status, "app": str(APP)}))
            return
        signature = subprocess.run(
            ["/usr/bin/codesign", "-dvvv", APP],
            capture_output=True,
            text=True,
            check=True,
        )
        print(APP)
        lines = signature.stderr.splitlines()
        print(next(line for line in lines if line.startswith("CDHash=")))
        for key, name in (
            ("ax", "辅助功能 (AX)"),
            ("post", "合成输入"),
            ("screen", "录屏"),
        ):
            print(f"{name}：{'通过' if status[key] else '未通过'}")


if __name__ == "__main__":
    main()
