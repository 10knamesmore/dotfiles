#!/bin/sh
set -eu

app=$1
binary="$app/Contents/MacOS/pi-rex-links"
if [ ! -x "$binary" ] || [ main.m -nt "$binary" ] || [ install.sh -nt "$binary" ]; then
    mkdir -p "$(dirname "$app")"
    staging=$(mktemp -d "$(dirname "$app")/.pi-rex-links.XXXXXX")
    trap 'rm -rf "$staging"' EXIT
    cc -O2 -fobjc-arc -framework AppKit main.m -o "$staging/pi-rex-links"
    mkdir -p "$app/Contents/MacOS"
    mv -f "$staging/pi-rex-links" "$binary"
fi

if ! cmp -s Info.plist "$app/Contents/Info.plist"; then
    install -m 644 Info.plist "$app/Contents/Info.plist"
fi
if ! codesign --verify "$app" 2>/dev/null; then
    codesign --force --sign - "$app"
fi
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
