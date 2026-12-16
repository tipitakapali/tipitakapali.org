#!/usr/bin/env python3
"""Patch flutter_inappwebview_windows shutdown crash on Windows.

FlutterWindowsEngine::~FlutterWindowsEngine() calls messenger_->SetEngine(nullptr)
BEFORE Stop() invokes plugin destructors (~FlutterInappwebviewWindowsPlugin()).
When InAppWebView::~InAppWebView() disposes FindInteractionController and other
ChannelDelegates, UnregisterMethodCallHandler() calls
channel->SetMethodCallHandler(nullptr) -> FlutterDesktopMessengerSetCallback(),
which dereferences a null engine pointer and crashes with 0xc000041d on exit.

This script patches flutter_inappwebview_windows so UnregisterMethodCallHandler()
skips SetMethodCallHandler(nullptr) once ~FlutterInappwebviewWindowsPlugin() begins.
"""

from __future__ import annotations

import argparse
import glob
import os
import sys
from pathlib import Path


def discover_plugin_dirs(app_dir: Path) -> list[Path]:
    candidates: list[Path] = []
    symlink_dir = (
        app_dir
        / "windows"
        / "flutter"
        / "ephemeral"
        / ".plugin_symlinks"
        / "flutter_inappwebview_windows"
    )
    if symlink_dir.exists():
        candidates.append(symlink_dir)

    pub_roots: list[Path] = []
    if os.environ.get("PUB_CACHE"):
        pub_roots.append(Path(os.environ["PUB_CACHE"]))
    if os.environ.get("LOCALAPPDATA"):
        pub_roots.append(Path(os.environ["LOCALAPPDATA"]) / "Pub" / "Cache")
    pub_roots.append(Path.home() / ".pub-cache")

    for root in pub_roots:
        pattern = str(root / "hosted" / "pub.dev" / "flutter_inappwebview_windows-*")
        for match in sorted(glob.glob(pattern)):
            candidates.append(Path(match))

    seen: set[str] = set()
    unique: list[Path] = []
    for c in candidates:
        resolved = str(c.resolve())
        if resolved not in seen and (Path(resolved) / "windows").is_dir():
            seen.add(resolved)
            unique.append(Path(resolved))
    return unique


def _read_text_preserve_eol(path: Path) -> tuple[str, str]:
    raw = path.read_bytes()
    eol = "\r\n" if b"\r\n" in raw else "\n"
    text = raw.decode("utf-8").replace("\r\n", "\n")
    return text, eol


def _write_text_preserve_eol(path: Path, text: str, eol: str) -> None:
    out = text.replace("\n", eol).encode("utf-8")
    path.write_bytes(out)


def patch_channel_delegate_h(path: Path) -> bool:
    text, eol = _read_text_preserve_eol(path)
    if "IsEngineDestroying()" in text:
        return False

    inc_anchor = "#include <flutter/method_channel.h>"
    assert inc_anchor in text, f"Missing anchor {inc_anchor!r} in {path}"
    if "#include <atomic>" not in text:
        text = text.replace(inc_anchor, f"#include <atomic>\n{inc_anchor}", 1)

    method_anchor = "    void UnregisterMethodCallHandler() const;"
    assert method_anchor in text, f"Missing anchor {method_anchor!r} in {path}"
    replacement = (
        "    void UnregisterMethodCallHandler() const;\n"
        "    static void SetEngineDestroying(bool destroying);\n"
        "    static bool IsEngineDestroying();\n"
        "\n"
        "  private:\n"
        "    static std::atomic<bool> is_engine_destroying_;"
    )
    text = text.replace(method_anchor, replacement, 1)
    _write_text_preserve_eol(path, text, eol)
    return True


def patch_channel_delegate_cpp(path: Path) -> bool:
    text, eol = _read_text_preserve_eol(path)
    if "is_engine_destroying_" in text:
        return False

    old_fn = (
        "  void ChannelDelegate::UnregisterMethodCallHandler() const\n"
        "  {\n"
        "    if (channel) {\n"
        "      channel->SetMethodCallHandler(nullptr);\n"
        "    }\n"
        "  }"
    )
    assert old_fn in text, f"Missing UnregisterMethodCallHandler() in {path}"
    new_fn = (
        "  std::atomic<bool> ChannelDelegate::is_engine_destroying_{false};\n\n"
        "  void ChannelDelegate::SetEngineDestroying(bool destroying)\n"
        "  {\n"
        "    is_engine_destroying_.store(destroying);\n"
        "  }\n\n"
        "  bool ChannelDelegate::IsEngineDestroying()\n"
        "  {\n"
        "    return is_engine_destroying_.load();\n"
        "  }\n\n"
        "  void ChannelDelegate::UnregisterMethodCallHandler() const\n"
        "  {\n"
        "    if (channel && !is_engine_destroying_.load()) {\n"
        "      channel->SetMethodCallHandler(nullptr);\n"
        "    }\n"
        "  }"
    )
    text = text.replace(old_fn, new_fn, 1)
    _write_text_preserve_eol(path, text, eol)
    return True


def patch_custom_platform_view_cc(path: Path) -> bool:
    text, eol = _read_text_preserve_eol(path)
    if "ChannelDelegate::IsEngineDestroying()" in text:
        return False

    inc_anchor = '#include "custom_platform_view.h"'
    assert inc_anchor in text, f"Missing anchor {inc_anchor!r} in {path}"
    if '#include "../types/channel_delegate.h"' not in text:
        text = text.replace(
            inc_anchor, f'{inc_anchor}\n#include "../types/channel_delegate.h"', 1
        )

    old_fn = (
        "  void CustomPlatformView::UnregisterMethodCallHandler() const\n"
        "  {\n"
        "    if (method_channel_) {\n"
        "      method_channel_->SetMethodCallHandler(nullptr);\n"
        "      if (view && view->channelDelegate) {\n"
        "        view->channelDelegate->UnregisterMethodCallHandler();\n"
        "      }\n"
        "    }\n"
        "  }"
    )
    assert old_fn in text, f"Missing CustomPlatformView::UnregisterMethodCallHandler() in {path}"
    new_fn = (
        "  void CustomPlatformView::UnregisterMethodCallHandler() const\n"
        "  {\n"
        "    if (method_channel_ && !ChannelDelegate::IsEngineDestroying()) {\n"
        "      method_channel_->SetMethodCallHandler(nullptr);\n"
        "      if (view && view->channelDelegate) {\n"
        "        view->channelDelegate->UnregisterMethodCallHandler();\n"
        "      }\n"
        "    }\n"
        "  }"
    )
    text = text.replace(old_fn, new_fn, 1)
    _write_text_preserve_eol(path, text, eol)
    return True


def patch_plugin_cpp(path: Path) -> bool:
    text, eol = _read_text_preserve_eol(path)
    if "ChannelDelegate::SetEngineDestroying(true);" in text:
        return False

    inc_anchor = '#include "platform_util.h"'
    assert inc_anchor in text, f"Missing anchor {inc_anchor!r} in {path}"
    if '#include "types/channel_delegate.h"' not in text:
        text = text.replace(
            inc_anchor, f'{inc_anchor}\n#include "types/channel_delegate.h"', 1
        )

    ctor_anchor = (
        "  FlutterInappwebviewWindowsPlugin::FlutterInappwebviewWindowsPlugin(flutter::PluginRegistrarWindows* registrar)\n"
        "    : registrar(registrar)\n"
        "  {"
    )
    assert ctor_anchor in text, f"Missing constructor anchor in {path}"
    text = text.replace(
        ctor_anchor,
        f"{ctor_anchor}\n    ChannelDelegate::SetEngineDestroying(false);",
        1,
    )

    dtor_anchor = (
        "  FlutterInappwebviewWindowsPlugin::~FlutterInappwebviewWindowsPlugin()\n"
        "  {"
    )
    assert dtor_anchor in text, f"Missing destructor anchor in {path}"
    text = text.replace(
        dtor_anchor,
        f"{dtor_anchor}\n    ChannelDelegate::SetEngineDestroying(true);",
        1,
    )

    _write_text_preserve_eol(path, text, eol)
    return True


def patch_plugin_dir(plugin_dir: Path) -> int:
    win_dir = plugin_dir / "windows"
    targets = [
        (win_dir / "types" / "channel_delegate.h", patch_channel_delegate_h),
        (win_dir / "types" / "channel_delegate.cpp", patch_channel_delegate_cpp),
        (
            win_dir / "custom_platform_view" / "custom_platform_view.cc",
            patch_custom_platform_view_cc,
        ),
        (win_dir / "flutter_inappwebview_windows_plugin.cpp", patch_plugin_cpp),
    ]
    changed = 0
    for file_path, fn in targets:
        assert file_path.is_file(), f"Expected file not found: {file_path}"
        if fn(file_path):
            changed += 1
            print(f"[patched] {file_path}")
        else:
            print(f"[ok] already patched: {file_path}")
    return changed


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Patch flutter_inappwebview_windows shutdown crash."
    )
    parser.add_argument(
        "--plugin-dir",
        action="append",
        default=[],
        help="Explicit flutter_inappwebview_windows directory to patch (repeatable).",
    )
    parser.add_argument(
        "--allow-missing",
        action="store_true",
        help="Exit 0 if no flutter_inappwebview_windows directory is found.",
    )
    args = parser.parse_args()

    app_dir = Path(__file__).resolve().parent.parent
    if args.plugin_dir:
        dirs = [Path(p).resolve() for p in args.plugin_dir]
    else:
        dirs = discover_plugin_dirs(app_dir)

    if not dirs:
        msg = "No flutter_inappwebview_windows directory found to patch."
        if args.allow_missing:
            print(f"[skip] {msg}")
            return 0
        print(f"[error] {msg}", file=sys.stderr)
        return 1

    total_changed = 0
    for d in dirs:
        total_changed += patch_plugin_dir(d)
    print(f"Done. Checked {len(dirs)} plugin dir(s), patched {total_changed} file(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
