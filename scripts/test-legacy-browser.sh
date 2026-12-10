#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  75)
    revision=641577
    checksum=0054dfb153e6bcb622261f4c15692881ff7a22f97ae02662ed3aec10dc11f93f
    ;;
  84)
    revision=768783
    checksum=c8aafc6369e8dde34ec5ac843cea2cba72a3f885be01fcca2e3e98494e89a267
    ;;
  *)
    printf '%s\n' '사용법: pnpm test:browser:legacy 75 또는 pnpm test:browser:legacy 84' >&2
    exit 2
    ;;
esac

engine="${CONTAINER_ENGINE:-podman}"
image="wasm-media-encoders-chromium$1"
"$engine" build -t "$image" \
  --build-arg "CHROMIUM_REVISION=$revision" --build-arg "CHROMIUM_SHA256=$checksum" \
  docker/browser-floor
"$engine" run --rm --network none -e "CHROME_MAJOR=$1" -v "$PWD:/repo:ro" \
  "$image" node scripts/test-browser-floor.mjs
