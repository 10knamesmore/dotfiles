#!/bin/sh
set -eu

app=$1
source="$HOME/.local/bin/tlink"
binary="$app/Contents/MacOS/tlink"
if [ ! -x "$source" ]; then
    printf 'Missing executable: %s. Run dots install first.\n' "$source" >&2
    exit 1
fi

if [ ! -x "$binary" ] || [ "$source" -nt "$binary" ] ||
    ! cmp -s macos/Info.plist "$app/Contents/Info.plist" ||
    ! codesign --verify "$app" 2>/dev/null; then
    mkdir -p "$app/Contents/MacOS"
    install -m 755 "$source" "$binary"
    install -m 644 macos/Info.plist "$app/Contents/Info.plist"
    codesign --force --sign - "$app"
fi
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
