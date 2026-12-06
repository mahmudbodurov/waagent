#!/usr/bin/env bash
# Starts WebDriverAgent on the USB-connected iPhone and forwards it to 127.0.0.1:8100 (iproxy).
# Usage: npm run ios:wda            (builds on first run, then just launches)
#        npm run ios:wda -- --build (rebuild, e.g. after the free 7-day signature expired)
# Needs: Xcode with your Apple ID, ~/WebDriverAgent, `brew install libimobiledevice`. See docs/ios.md.
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then
  WDA_TEAM_ID="${WDA_TEAM_ID:-$(grep -E '^WDA_TEAM_ID=' .env | tail -1 | cut -d= -f2- || true)}"
fi

WDA_DIR="${WDA_DIR:-$HOME/WebDriverAgent}"
DERIVED="${WDA_DERIVED_DATA:-$HOME/Library/Caches/wpbot-wda}"
PORT="${WDA_PORT:-8100}"

if [ -z "${WDA_TEAM_ID:-}" ]; then
  echo "Set WDA_TEAM_ID (Xcode → Settings → Accounts → your team ID) in .env." >&2
  exit 1
fi
command -v iproxy >/dev/null || { echo "iproxy missing: brew install libimobiledevice" >&2; exit 1; }
[ -d "$WDA_DIR" ] || { echo "WebDriverAgent not found at $WDA_DIR (see docs/ios.md)." >&2; exit 1; }

UDID="${IOS_DEVICE_UDID:-}"
if [ -z "$UDID" ]; then
  tmp="$(mktemp)"
  xcrun devicectl list devices --json-output "$tmp" >/dev/null 2>&1 || true
  UDID="$(python3 -c '
import json, sys
devices = json.load(open(sys.argv[1])).get("result", {}).get("devices", [])
for d in devices:
    hw = d.get("hardwareProperties", {})
    if hw.get("platform") == "iOS" and d.get("connectionProperties", {}).get("pairingState") == "paired":
        print(hw.get("udid", "")); break
' "$tmp" 2>/dev/null || true)"
  rm -f "$tmp"
fi
[ -n "$UDID" ] || { echo "No paired iPhone found. Connect it by USB and unlock it." >&2; exit 1; }

TEAM_LOWER="$(echo "$WDA_TEAM_ID" | tr '[:upper:]' '[:lower:]')"
BUNDLE_ID="${WDA_BUNDLE_ID:-com.wda${TEAM_LOWER}.WebDriverAgentRunner}"
XCODE_ARGS=(-project "$WDA_DIR/WebDriverAgent.xcodeproj" -scheme WebDriverAgentRunner
  -destination "id=$UDID" -derivedDataPath "$DERIVED")

if [ "${1:-}" = "--build" ] || ! ls "$DERIVED"/Build/Products/*.xctestrun >/dev/null 2>&1; then
  echo "Building WebDriverAgent (a few minutes)…"
  xcodebuild build-for-testing "${XCODE_ARGS[@]}" -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$WDA_TEAM_ID" CODE_SIGN_STYLE=Automatic \
    PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" -quiet
fi

iproxy "$PORT" 8100 -u "$UDID" >/dev/null 2>&1 &
IPROXY_PID=$!
trap 'kill $IPROXY_PID 2>/dev/null || true' EXIT

echo "Starting WebDriverAgent on $UDID; IOS_WDA_URL=http://127.0.0.1:$PORT. Ctrl+C stops it."
# The runner exits when iOS kills it (screen lock, app switcher, memory), so keep restarting it.
while true; do
  log="$(mktemp)"
  set +e
  xcodebuild test-without-building "${XCODE_ARGS[@]}" 2>&1 | tee "$log" |
    grep --line-buffered -E "ServerURLHere|not been explicitly trusted|^xcodebuild: error" |
    awk '/ServerURLHere/ { print "WebDriverAgent is ready."; fflush(); next } { print; fflush() }'
  set -e
  if grep -q "explicitly trusted" "$log"; then
    rm -f "$log"
    echo "Trust your Apple ID on the iPhone: Settings → General → VPN & Device Management." >&2
    exit 1
  fi
  rm -f "$log"
  echo "WebDriverAgent stopped (phone locked or app closed?). Restarting in 5 seconds…"
  sleep 5
done
