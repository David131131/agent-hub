#!/bin/bash
# Diagnostic only. Compares notification and key storage behaviour of the packaged app on a real macOS session.
set -u
P="$PWD/.probe"; T=/tmp/probe-work; mkdir -p "$T"
sw_vers; csrutil status || true
shot() { screencapture -x "$T/$1.png" && sips -Z 1100 -s format jpeg -s formatOptions 45 "$T/$1.png" --out "$T/$1.jpg" >/dev/null && { echo "SHOT-BEGIN $1"; base64 -i "$T/$1.jpg" | fold -w 4000; echo "SHOT-END $1"; }; }
plist() { /usr/libexec/PlistBuddy -c "Set :$2 $3" "$1/Contents/Info.plist"; }
wait_log() { for _ in $(seq 1 "$2"); do grep -q '^.*s exit' "$1" 2>/dev/null && return; sleep 1; done; echo "(no exit line)"; }

base="dist/Agent-Hub-$(node -p "require('./package.json').version")-mac-$(node -p process.arch)"
ditto -x -k "$base.zip" "$T/pkg"
real="$T/pkg/Agent Hub.app"
echo "== packaged signature"; codesign -dv --verbose=2 "$real" 2>&1 | grep -E "Identifier|Signature|flags|Sealed|TeamIdentifier"
/usr/libexec/PlistBuddy -c "Print :LSMinimumSystemVersion" "$real/Contents/Info.plist"
echo "== npm Electron.app signature"; codesign -dv --verbose=2 desktop/node_modules/electron/dist/Electron.app 2>&1 | grep -E "Identifier|Signature|flags|Sealed|TeamIdentifier"

echo "== E native status, ad-hoc signed bundle, separate id"
n="/Applications/Probe Native.app"; mkdir -p "$n/Contents/MacOS"
cp "$real/Contents/Info.plist" "$n/Contents/Info.plist"
plist "$n" CFBundleExecutable native; plist "$n" CFBundleIdentifier com.agenthub.probe.native; plist "$n" CFBundleName ProbeNative; plist "$n" CFBundleDisplayName ProbeNative
/usr/libexec/PlistBuddy -c "Delete :NSMainNibFile" "$n/Contents/Info.plist"; /usr/libexec/PlistBuddy -c "Set :NSPrincipalClass NSApplication" "$n/Contents/Info.plist"
xcrun clang -fobjc-arc -framework AppKit -framework UserNotifications "$P/status.m" -o "$n/Contents/MacOS/native" && codesign --force --deep --sign - "$n"
rm -f /tmp/probe-native.log; open -n "$n"; sleep 13; cat /tmp/probe-native.log || echo "no native log"

echo "== A packaged build, main replaced, ad-hoc signed again, opened through LaunchServices"
a="/Applications/Agent Hub.app"; rm -rf "$a"; ditto "$real" "$a"
cp "$P/main.mjs" "$a/Contents/Resources/app/dist-electron/main.mjs"; codesign --force --deep --sign - "$a"
rm -f /tmp/probe-a.log; open -n "$a" --args --probe-log=/tmp/probe-a.log
sleep 5; shot a-prompt
echo "-- notification centre"; osascript "$P/click.applescript" 2>&1 | head -60
sleep 9; shot a-second; wait_log /tmp/probe-a.log 20; cat /tmp/probe-a.log
echo "== A2 same app started again after the permission answer"
rm -f /tmp/probe-a2.log; open -n "$a" --args --probe-log=/tmp/probe-a2.log; sleep 4; shot a2; wait_log /tmp/probe-a2.log 30; cat /tmp/probe-a2.log

echo "== C npm Electron.app, not re-signed"
rm -f /tmp/probe-c.log; open -n desktop/node_modules/electron/dist/Electron.app --args "$P/main.mjs" --probe-log=/tmp/probe-c.log; wait_log /tmp/probe-c.log 35; cat /tmp/probe-c.log

echo "== D Electron 36.9.5 bundle writes a secret, 45 reads it with the same app name and key"
mkdir -p "$T/old" && (cd "$T/old" && npm init -y >/dev/null && npm i electron@36.9.5 >/dev/null 2>&1)
make() { # source app, target, id
  ditto "$1" "$2"; rm -f "$2/Contents/Resources/default_app.asar"; mkdir -p "$2/Contents/Resources/app"
  cp "$P/main.mjs" "$2/Contents/Resources/app/main.mjs"
  echo '{"name":"probe","productName":"Hub Probe","version":"1.0.0","type":"module","main":"main.mjs"}' > "$2/Contents/Resources/app/package.json"
  plist "$2" CFBundleIdentifier "$3"; plist "$2" CFBundleName "Hub Probe"; codesign --force --deep --sign - "$2"
}
d="/Applications/Hub Probe 36.app"; f="/Applications/Hub Probe 45.app"
make "$T/old/node_modules/electron/dist/Electron.app" "$d" com.agenthub.probe.vault
make desktop/node_modules/electron/dist/Electron.app "$f" com.agenthub.probe.vault
hash() { codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'; }
K="$T/probe.keychain-db"; security create-keychain -p probe "$K"; security set-keychain-settings "$K"; security unlock-keychain -p probe "$K"
security list-keychains -d user -s "$K"; security default-keychain -d user -s "$K"
key=$(openssl rand -base64 16)
for acct in "Hub Probe" "Hub Probe Key"; do
  security add-generic-password -a "$acct" -s "Hub Probe Safe Storage" -w "$key" -A "$K"
  security set-generic-password-partition-list -S "apple-tool:,apple:,cdhash:$(hash "$d"),cdhash:$(hash "$f")" -a "$acct" -s "Hub Probe Safe Storage" -k probe "$K" >/dev/null
done
rm -f /tmp/vault.txt
open -n "$d" --args --probe-log=/tmp/probe-d36.log --vault=/tmp/vault.txt; wait_log /tmp/probe-d36.log 30; cat /tmp/probe-d36.log
open -n "$f" --args --probe-log=/tmp/probe-d45.log --vault=/tmp/vault.txt; wait_log /tmp/probe-d45.log 30; cat /tmp/probe-d45.log; shot vault
security dump-keychain "$K" | grep -E '"svce"|"acct"'
