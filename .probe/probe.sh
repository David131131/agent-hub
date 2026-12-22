#!/bin/bash
# Diagnostic only. Hosted runners ship with the notification centre switched off, so turn it on,
# then check that the ad-hoc signed package can ask for permission and show notifications.
set -u
P="$PWD/.probe"; T=/tmp/probe-work; mkdir -p "$T"; uid=$(id -u); arch=$(node -p process.arch)
sw_vers; csrutil status
shot() { screencapture -x "$T/$1.png" && sips -Z 1300 -s format jpeg -s formatOptions 55 "$T/$1.png" --out "$T/$1.jpg" >/dev/null && { echo "SHOT-BEGIN $1"; base64 -i "$T/$1.jpg" | fold -w 4000; echo "SHOT-END $1"; }; }
ui() { osascript "$P/ui.applescript" "$@" 2>&1 | tee "$T/ui.txt" | head -60; }
has() { for _ in $(seq 1 "$2"); do grep -q -- "$1" "$D/log" 2>/dev/null && return 0; sleep 0.25; done; echo "(timed out waiting for: $1)"; return 1; }
grant() { for f in "$HOME/Library/Preferences/com.apple.ncprefs.plist" "$HOME/Library/Group Containers/group.com.apple.usernoted/Library/Preferences/group.com.apple.usernoted.plist"; do [ -f "$f" ] && plutil -convert json -o "$T/nc.json" "$f" 2>/dev/null; plutil -p "$f" 2>/dev/null | grep -B4 -A10 'com.agenthub' | grep -E 'auth|bundle-id|flags|path' ; done; }
centre() { sed -nE "s/.* (-?[0-9]+),(-?[0-9]+)\+([0-9]+)x([0-9]+) .*$1.*/\1 \2 \3 \4/p" "$T/ui.txt" | head -1 | awk '{print $1+$3/2, $2+$4/2}'; }

allow() { # $1 = label; presses Allow in the permission prompt when there is one
  ui Allow
  grep -q "PRESSED Allow" "$T/ui.txt" && { sleep 1; return; }
  grep -qiE "Notifications may include|would like to send" "$T/ui.txt" || { echo "(no permission prompt)"; return; }
  echo "-- no Allow action, trying the mouse"
  "$T/mouse" $(centre "Notifications may include"); sleep 1; ui >/dev/null; cat "$T/ui.txt" | head -40; shot "$1-hover"
  local o; o=$(centre "Options"); [ -n "$o" ] && { "$T/mouse" $o click; sleep 1; ui; shot "$1-options"; local a; a=$(centre "Allow"); [ -n "$a" ] && "$T/mouse" $a click || osascript -e 'tell application "System Events" to key code 125' -e 'tell application "System Events" to key code 36'; sleep 1; }
}

run_case() { # $1 = app, $2 = label
  D="$T/$2"; mkdir -p "$D"; echo "== $2: $(codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p')"
  open -n "$1" --args --probe-dir="$D" --probe-name="$2"; has ready 80 || return
  touch "$D/fire"; has "$2-1 event" 40; sleep 2; shot "$2-first"; allow "$2"
  sleep 1; touch "$D/fire"; has "$2-2 event" 40; sleep 1.3; shot "$2-second"; echo "-- on screen now"; ui press
  touch "$D/history"; has history 20; sleep 0.5
  touch "$D/quit"; sleep 1; echo "-- app log"; cat "$D/log"; echo "-- permission record"; grant
}

echo "== notification centre on"
nc=/System/Library/LaunchAgents/com.apple.notificationcenterui.plist; label=$(/usr/libexec/PlistBuddy -c "Print :Label" "$nc")
launchctl print-disabled "gui/$uid" | grep -i notificationcenter
launchctl enable "gui/$uid/$label"; launchctl enable "user/$uid/$label"
launchctl bootstrap "gui/$uid" "$nc" || sudo launchctl bootstrap "gui/$uid" "$nc" || launchctl load -w "$nc"
launchctl kickstart "gui/$uid/$label"; sleep 4; pgrep -lf NotificationCenter || echo "notification centre did not start"
xcrun clang -framework ApplicationServices "$P/mouse.m" -o "$T/mouse"
echo "== control"; osascript -e 'display notification "control body" with title "Control"'; sleep 1.5; shot control; ui

base="dist/Agent-Hub-$(node -p "require('./package.json').version")-mac-$arch"
ditto -x -k "$base.zip" "$T/new"; new="$T/new/Agent Hub.app"; app="/Applications/Agent Hub.app"
place() { rm -rf "$app"; ditto "$1" "$app"; test -f "$app/Contents/Resources/app/dist-electron/main.mjs" && cp "$P/main.mjs" "$app/Contents/Resources/app/dist-electron/main.mjs"; codesign --force --deep --sign - "$app" 2>/dev/null; }

if [ "$arch" = arm64 ]; then
  curl -sSfL -o "$T/old.zip" https://github.com/David131131/agent-hub/releases/download/v0.7.2/Agent-Hub-0.7.2-mac-arm64.zip && ditto -x -k "$T/old.zip" "$T/old"
  place "$T/old/Agent Hub.app"; run_case "$app" released-v072
fi
place "$new"; run_case "$app" electron45
echo "next build" > "$app/Contents/Resources/app/next-build.txt"; codesign --force --deep --sign - "$app" 2>/dev/null; run_case "$app" electron45-rebuilt
f="/Applications/Hub Fresh.app"; ditto "$app" "$f"; /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.agenthub.fresh" "$f/Contents/Info.plist"; codesign --force --deep --sign - "$f" 2>/dev/null; run_case "$f" fresh-install
