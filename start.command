#!/bin/bash
# Podium 2027 launcher for a Mac: double-click in Finder, or run `sh start.command`.
# Finds Node even when it is only installed through nvm, starts the game on this computer
# and opens it in the default browser. If the game is already running it only opens the
# browser. The Windows launcher is start.bat.
#
# The first double-click after a download may be refused by macOS (the file came from the
# internet). Right-click it and choose Open, or run it from Terminal: sh start.command

cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8080}"

pause() {
  printf "Press Return to close. "
  read -r _
}

find_node() {
  if command -v node >/dev/null 2>&1; then command -v node; return; fi
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
    if command -v node >/dev/null 2>&1; then command -v node; return; fi
  fi
  newest=$(ls -d "$NVM_DIR"/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -n 1)
  if [ -n "$newest" ]; then echo "$newest"; return; fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$candidate" ]; then echo "$candidate"; return; fi
  done
}

if [ ! -f server.mjs ]; then
  echo "This file only works inside the unzipped Podium folder."
  echo "Unzip the download, open the new folder and double-click start.command there."
  pause
  exit 1
fi

NODE="$(find_node)"
if [ -z "$NODE" ]; then
  echo "Podium needs Node.js, and it is not installed on this computer."
  echo "  1. Open https://nodejs.org in your browser and download the LTS installer."
  echo "  2. Run the installer and accept the default options."
  echo "  3. Double-click start.command again."
  pause
  exit 1
fi

MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
if [ -z "$MAJOR" ] || [ "$MAJOR" -lt 18 ]; then
  echo "Podium needs Node.js 18 or newer; found $("$NODE" -v 2>/dev/null) at $NODE."
  echo "Install the LTS version from https://nodejs.org, then double-click start.command again."
  pause
  exit 1
fi

# `open` on a Mac; on Linux, the desktop's opener when there is one.
OPEN=open
command -v open >/dev/null 2>&1 || OPEN=xdg-open

URL="http://localhost:$PORT/"
if curl -fsS "${URL}api/health" >/dev/null 2>&1; then
  echo "Podium is already running at $URL, opening it."
  "$OPEN" "$URL"
  exit 0
fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $PORT is used by another program:"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
  echo "Stop it (or restart this computer), or run: PORT=8181 sh start.command"
  pause
  exit 1
fi

echo "Starting Podium with $("$NODE" -v) ($NODE)"
echo "Leave this window open while you play. Close it (or press Ctrl+C) to stop."
(
  for _ in $(seq 1 50); do
    if curl -fsS "${URL}api/health" >/dev/null 2>&1; then "$OPEN" "$URL"; exit 0; fi
    sleep 0.2
  done
) &

# An office network that inspects HTTPS re-signs certificates: let Node trust the ones this
# computer trusts (it matters when this game is linked to a main host).
export NODE_USE_SYSTEM_CA=1
# Ctrl+C stops the game, which saves and exits cleanly; this script then ends without an error.
trap : INT
PORT="$PORT" "$NODE" server.mjs
status=$?
if [ "$status" -ne 0 ]; then
  echo
  echo "Podium stopped, or could not start. The lines above say why."
  pause
fi
exit "$status"
