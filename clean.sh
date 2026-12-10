#!/usr/bin/env bash
# 다시 만들 수 있는 것을 모두 지운다: JS 빌드 산출물, 캐시, node_modules, WASM, 코덱 네이티브 빌드 캐시.
#
# WASM은 Emscripten이 있어야 다시 빌드할 수 있다. emcc가 없는 호스트에서는 지운 뒤 개발 이미지에서
# 빌드하기 전까지 `pnpm dev`와 테스트를 실행할 수 없다. WASM을 남기려면 --keep-wasm을 쓴다.
#
# 지울 경로는 이름으로 검색하지 않고 아래 목록에 적는다. 코덱 서브모듈(`*-src`) 안에도 build, dist 같은
# 이름의 디렉터리가 있을 수 있어서다. `_tmp/`, `_works/`, `.env*.local`은 지우지 않는다.

set -Eeuo pipefail

readonly REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd -- "$REPO_ROOT"

usage() {
  cat <<'USAGE'
usage: clean.sh [--keep-wasm] [--keep-deps] [--dry-run]

  (기본)       다시 만들 수 있는 것을 모두 지운다.
               - JS 빌드 산출물과 캐시: dist, .turbo, Vite 캐시, *.tgz
               - node_modules
               - 완성된 WASM(wasm/, src/wasm/build*)과 코덱 네이티브 빌드 캐시(src/wasm/build-codecs)
  --keep-wasm  완성된 WASM과 네이티브 빌드 캐시를 남긴다. emcc가 없는 호스트에서
               pnpm dev를 계속 쓰려면 이 옵션을 준다.
  --keep-deps  node_modules를 남긴다.
  --dry-run    지우지 않고 대상과 크기만 출력한다.

다시 만들기: pnpm install --frozen-lockfile 뒤 pnpm dev 또는 pnpm build.
WASM 빌드에는 Emscripten이 필요하다. 없으면 개발 이미지에서 빌드한다(루트 README의 "산출물 정리" 절).
USAGE
}

deps=true
wasm=true
dry_run=false
for arg in "$@"; do
  case "$arg" in
    --keep-deps) deps=false ;;
    --keep-wasm) wasm=false ;;
    --dry-run) dry_run=true ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
done

readonly LIBRARY=packages/wasm-media-encoders

# 저장소 루트 기준 glob. 일치하는 경로가 없으면 건너뛴다.
patterns=(
  .turbo
  'apps/*/.turbo'
  'packages/*/.turbo'
  'apps/*/dist'
  'packages/*/dist'
  .vite
  'apps/*/.vite'
  '*.tgz'
  'packages/*/*.tgz'
)
if [[ "$wasm" == true ]]; then
  patterns+=(
    "$LIBRARY/wasm"
    "$LIBRARY/src/wasm/build"
    "$LIBRARY/src/wasm/build-dev"
    "$LIBRARY/src/wasm/build-codecs"
  )
fi
if [[ "$deps" == true ]]; then
  patterns+=(node_modules 'apps/*/node_modules' 'packages/*/node_modules')
else
  # node_modules를 남길 때는 그 안의 Vite 캐시만 지운다.
  patterns+=('apps/*/node_modules/.vite')
fi

shopt -s nullglob
targets=()
for pattern in "${patterns[@]}"; do
  # 의도적으로 따옴표 없이 펼쳐 glob을 적용한다. 목록의 패턴에는 공백이 없다.
  # shellcheck disable=SC2206
  matches=($pattern)
  for path in "${matches[@]}"; do
    # wildcard가 없는 패턴은 nullglob에서도 그대로 남으므로 존재를 따로 확인한다.
    if [[ -e "$path" || -L "$path" ]]; then
      targets+=("$path")
    fi
  done
done

size_kb() {
  # 크기는 출력용이다. 읽지 못하는 항목이 있어도 삭제를 막지 않는다.
  { du -sk -- "$1" 2>/dev/null || true; } | cut -f1
}

human() {
  local kb=$1
  if ((kb >= 1048576)); then
    printf '%d.%d GiB' $((kb / 1048576)) $(((kb % 1048576) * 10 / 1048576))
  elif ((kb >= 1024)); then
    printf '%d.%d MiB' $((kb / 1024)) $(((kb % 1024) * 10 / 1024))
  else
    printf '%d KiB' "$kb"
  fi
}

total_kb=0
for path in "${targets[@]}"; do
  kb=$(size_kb "$path")
  kb=${kb:-0}
  total_kb=$((total_kb + kb))
  if [[ "$dry_run" == true ]]; then
    printf '[dry-run] %-52s %s\n' "$path" "$(human "$kb")"
  else
    rm -rf -- "$path"
    printf 'removed   %-52s %s\n' "$path" "$(human "$kb")"
  fi
done

if [[ "$dry_run" == true ]]; then
  printf '지울 대상 %d개, %s\n' "${#targets[@]}" "$(human "$total_kb")"
else
  printf '지운 대상 %d개, %s\n' "${#targets[@]}" "$(human "$total_kb")"
fi

if [[ "$wasm" == true ]] && ! command -v emcc >/dev/null 2>&1; then
  printf '참고: 이 호스트에는 emcc가 없다. WASM은 개발 이미지에서 다시 빌드한다(루트 README의 "산출물 정리" 절).\n'
fi
