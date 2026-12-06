#!/bin/sh
# Deploy Podium to Cloudflare (HOSTING.md): `npm run deploy:cloud`, from a plain checkout.
# Uses a pinned Wrangler through npx, so nothing is installed into this folder. It asks no
# questions: if this machine is not logged in to Cloudflare it says so and stops.
#
# On the laptop: run `npx wrangler login` once (one click in the browser), then this.
# In GitHub Actions: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID come from the repository's secrets.
set -eu
cd "$(dirname "$0")/.."

# An office network that re-signs HTTPS needs Node to trust the system's certificates; harmless elsewhere.
export NODE_USE_SYSTEM_CA=1
export WRANGLER_SEND_METRICS=false
WRANGLER="npx --yes wrangler@4"

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  who="$($WRANGLER whoami 2>&1 || true)"
  case "$who" in
    *"not authenticated"*)
      echo "Podium is not deployed: this computer is not logged in to Cloudflare." >&2
      echo "Run this once:    npx wrangler login" >&2
      echo "then run again:   npm run deploy:cloud" >&2
      exit 1
      ;;
  esac
fi

log="$(mktemp)"
trap 'rm -f "$log"' EXIT
status=0
$WRANGLER deploy >"$log" 2>&1 </dev/null || status=$?
cat "$log"
if [ "$status" -ne 0 ]; then
  echo "Podium is not deployed: the deploy failed (see the lines above)." >&2
  exit "$status"
fi
address="$(grep -Eo 'https://[A-Za-z0-9.-]+\.workers\.dev' "$log" | head -n 1 || true)"
if [ -n "$address" ]; then
  echo "Podium is live at: $address"
else
  echo "Podium is deployed. Its address is in the lines above, or under Workers & Pages in the Cloudflare dashboard."
fi
