#!/usr/bin/env bash
# Builds, copies the app to the Sprite, and (re)starts it. Data in /home/sprite/elf-data is never touched.
set -euo pipefail
export MSYS_NO_PATHCONV=1
SPRITE="${1:-use-elf-on-duty}"
cd "$(dirname "$0")/.."
# Optional, not in git: ELF_PUBLIC_URL=https://... if people reach the app through the forwarder.
if [ -f .env.deploy ]; then . ./.env.deploy; fi
PUBLIC="${ELF_PUBLIC_URL:-}"
# Also optional: ELF_SIGNUPS=1 lets anyone create an account.
SIGNUPS="${ELF_SIGNUPS:-0}"
[[ "$SIGNUPS" =~ ^[01]$ ]] || { echo "ELF_SIGNUPS must be 0 or 1" >&2; exit 1; }
[[ -z "$PUBLIC" || "$PUBLIC" =~ ^https://[A-Za-z0-9.-]+$ ]] || { echo "ELF_PUBLIC_URL must look like https://name.example" >&2; exit 1; }
npx tsc --noEmit & a=$!
npx vite build web >/dev/null & b=$!
wait $a; wait $b
tar -czf elf-release.tgz package.json package-lock.json src web/dist
trap 'rm -f elf-release.tgz' EXIT
fly sprites file push -s "$SPRITE" ./elf-release.tgz /home/sprite/elf-release.tgz >/dev/null
fly sprites exec -s "$SPRITE" --no-stdin -- bash -lc '
  set -e
  mkdir -p ~/elf ~/elf-data && cd ~/elf
  rm -rf src web/dist && tar -xzf ~/elf-release.tgz && rm ~/elf-release.tgz
  npm ci --omit=dev --no-audit --no-fund --silent
  sprite-env services create http --restart always --http-port 8080 --dir /home/sprite/elf --env ELF_DATA_DIR=/home/sprite/elf-data -- /bin/bash -lc "ELF_SIGNUPS='"$SIGNUPS"' ELF_PUBLIC_URL='"$PUBLIC"' exec node src/server.ts" >/dev/null
  sprite-env services restart http >/dev/null 2>&1 || true
  for i in $(seq 30); do curl -fsS localhost:8080/api/health && break; sleep 1; done; echo
'
fly sprites url -s "$SPRITE"
