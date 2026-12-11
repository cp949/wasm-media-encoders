# wasm-media-encoders

브라우저와 Node.js에서 WebAssembly로 MP3, Ogg Vorbis, Ogg Opus, WebM Opus, FLAC을 인코딩하고 WAV도 저장하는 npm 패키지 `@cp949/wasm-media-encoders`의 저장소다.

패키지를 쓰려는 경우에는 [패키지 README](packages/wasm-media-encoders/README.md)를 본다. 설치 방법과 API 예제가 거기에 있다. 이 문서는 저장소에서 빌드, 검증, 릴리스하는 절차를 다룬다.

## 저장소 구성

| 경로 | 내용 |
| --- | --- |
| `packages/wasm-media-encoders/` | npm에 게시하는 패키지. TypeScript 소스, C 래퍼, 코덱 서브모듈, `Makefile` |
| `apps/demo/` | 브라우저 데모 |
| `scripts/` | 생성기와 검증 스크립트 |
| `docs/` | [설계 색인](DESIGN.md)이 가리키는 ADR과 설계 문서, 작업 규칙 |
| `.devcontainer/` | 빌드·검증에 쓰는 개발 이미지 |

작업 규칙은 [AGENTS.md](AGENTS.md)에, 용어는 [CONTEXT.md](CONTEXT.md)에 있다.

## 지원 범위

| 배포 경로 | 기준 |
| --- | --- |
| 브라우저 ESM 및 데모 | Chrome 75 타깃. Chromium 75.0.3738.0 및 84.0.4147.0 실행 확인 |
| Node.js ESM | Node.js 22.18 이상 |

브라우저 하한의 근거는 [ADR-0001](docs/adr/0001-chrome-75-browser-floor.md)에 있다.

## 로컬 개발

필요한 도구는 다음과 같다.

- Node.js 22.18 이상. 개발 이미지와 CI는 `.nvmrc`의 22.24.0을 쓴다. 24.20.0에서도 `pnpm verify`가 통과하는 것을 확인했다.
- pnpm 12.28.0
- GNU Make, CMake
- Emscripten SDK 4.0.23
- GNU coreutils의 `sha256sum`(호스트에서 빌드할 때)

Dev Container(`.devcontainer/`)는 Node.js 22.24.0, Emscripten, 외부 디코더 검사용 FFmpeg 7.0.2를 함께 제공한다. 호스트에 Emscripten을 설치하지 않으려면 Dev Container를 쓴다.

```sh
git submodule update --init --recursive
pnpm install --frozen-lockfile
pnpm dev
```

서브모듈은 `.gitmodules`의 `shallow = true`에 따라 고정된 커밋 하나만 받는다. 빌드는 서브모듈의 git 이력과 태그를 쓰지 않는다.

`pnpm dev`는 패키지를 빌드하고 데모를 띄운다. `emcc`가 없는 호스트에서는 이미 빌드된 `wasm/*.wasm`을 쓰고 JS만 다시 빌드한다. 이때 C 소스의 변경은 반영되지 않으므로, C를 고친 뒤에는 개발 이미지에서 빌드한다. 데모는 로컬 오디오 파일이나 내장 샘플을 MP3, Ogg Vorbis, Ogg Opus, WebM Opus, FLAC, WAV로 변환해 듣고 다운로드하게 한다. 코덱별 옵션과 인코딩 샘플레이트(장치 기본값, 44,100 Hz, 48,000 Hz)를 고를 수 있고, 결과에 입력 길이, 샘플레이트, 채널 수, 출력 크기, 평균 비트레이트, 인코딩 시간, 실시간 대비 배속을 표시한다. 인코딩은 Web Worker에서 실행하며 진행률 표시와 취소를 지원한다.

코덱 메타데이터와 파라미터 배치는 `packages/wasm-media-encoders/codecs.json`이 원본이다. 이 파일을 고친 뒤에는 `pnpm gen:codecs`로 생성 파일을 다시 만든다.

## 검증

```sh
pnpm verify
pnpm test:browser:legacy 75
pnpm test:browser:legacy 84
```

변경 범위별로 어떤 검증이 필요한지는 [공통 워크플로](docs/agents/workflow-shared.md#검증-게이트)에 있다.

### `pnpm verify`

다음을 순서대로 실행한다.

1. 생성 파일이 `codecs.json`과 같은지 확인(`pnpm check:generated`)
2. 포맷, 린트, 타입 검사, 테스트, 빌드
3. npm tarball을 설치해 엔트리, 타입, README 예제를 실행(`pnpm check:package`)
4. 브라우저 산출물의 정적 검사(`pnpm check:browser-floor`)
5. `ffmpeg`·`ffprobe`로 출력을 디코딩하는 외부 디코더 검사(`pnpm test:decoder`)

**외부 디코더 검사는 PATH에 FFmpeg 7.0.2가 있어야 한다. 없거나 버전이 다르면 건너뛰지 않고 실패한다.** 호스트에는 보통 없으므로 `verify`는 개발 이미지 안에서 실행한다. GitHub Actions의 `Verify`와 같은 명령은 다음과 같다.

```sh
docker build -t wasm-media-encoders-dev .devcontainer
docker run --rm --user "$(id -u):$(id -g)" \
  -e CI=true -e HOME=/tmp -e EM_CACHE=/tmp/emscripten-cache \
  -v "$PWD:/workspace" -w /workspace wasm-media-encoders-dev \
  sh -ec 'pnpm install --frozen-lockfile && pnpm verify'
```

rootless Podman에서는 `--user "$(id -u):$(id -g)"` 대신 `--userns=keep-id`를 쓴다.

### 구형 Chromium 검사

`pnpm test:browser:legacy 75`와 `84`는 앞서 빌드한 패키지와 데모를 네트워크가 격리된 Linux Chromium에서 실행한다. `verify`를 먼저 실행해 산출물을 만들어야 한다.

- 컨테이너 엔진은 Podman이 기본이다. Docker를 쓰려면 `CONTAINER_ENGINE=docker`를 지정한다.
- 설치된 Chrome으로 같은 검사를 하려면 `CHROME_BIN=/path/to/chrome pnpm test:browser`를 실행한다.

### 그 밖의 자료

- Worker 적용 전후 측정 결과: [인코더 성능 비교](docs/design/02-encoder-performance.md)
- 게시할 패키지만 tarball로 만들기: `pnpm --filter @cp949/wasm-media-encoders pack`. 패키지의 [배포 준비 단계](packages/wasm-media-encoders/package.json)가 빌드를 실행한다.

## 릴리스

`v*` 태그를 push하면 GitHub Actions의 [Release](.github/workflows/release.yml)가 `@cp949/wasm-media-encoders`를 npm에 게시한다. 브랜치 push는 게시하지 않는다.

1. `packages/wasm-media-encoders/package.json`의 `version`을 올리고 `CHANGELOG.md`의 `[Unreleased]`를 그 버전 항목으로 바꾼다.
2. 변경을 `main`에 커밋하고 push한다.
3. 버전과 같은 태그를 만들어 push한다. 버전이 1.2.3이면 다음과 같다.

```sh
git tag v1.2.3
git push origin v1.2.3
```

워크플로는 다음을 차례로 확인하고, 하나라도 실패하면 게시하지 않는다.

1. 태그 커밋이 `main`에 있다.
2. 태그와 `version`이 같다.
3. 개발 이미지에서 `pnpm verify`가 통과한다.
4. Chromium 75와 84 검사가 통과한다.

통과하면 그 산출물을 `npm publish --ignore-scripts --provenance`로 게시한다.

**게시한 버전은 다시 게시할 수 없다.** 태그를 잘못 push했으면 버전을 올려 새 태그로 게시한다.

- 인증은 npm trusted publishing(OIDC)이다. npmjs.com의 패키지 설정에서 trusted publisher로 저장소 `cp949/wasm-media-encoders`와 워크플로 파일명 `release.yml`을 등록해야 한다. npm 토큰은 저장소에 두지 않는다.
- 로컬 `npm publish`는 `scripts/publish-guard.mjs`가 막는다. `npm publish --dry-run`은 tarball 내용을 확인하는 용도로 허용한다.

## 코덱과 빌드

코덱 소스는 `packages/wasm-media-encoders/src/wasm/` 아래의 서브모듈이다. 아래 표의 경로는 그 디렉터리 기준이다.

| 라이브러리 | 버전 | 서브모듈 | 빌드 설정 |
| --- | --- | --- | --- |
| LAME | 3.100 | `lame/lame-src` | 인코딩 중 출력 호출을 제거한 포크 커밋을 쓴다. |
| libogg | 1.3.6 | `vorbis/ogg-src` | Vorbis와 Opus가 함께 쓴다. |
| libvorbis | 1.3.7 | `vorbis/vorbis-src` | Xiph의 최신 릴리스다. [Xiph 다운로드 목록](https://xiph.org/downloads/) |
| libopus | 1.6.1(`v1.6.1` 태그) | `opus/opus-src` | 고정 소수점 대신 기본 부동 소수점 빌드를 쓰고 SIMD·intrinsics는 끈다. |
| SpeexDSP | 1.2.1(`SpeexDSP-1.2.1` 태그) | `opus/speexdsp-src` | `libspeexdsp/resample.c` 한 파일만 컴파일한다. Opus가 직접 받지 않는 입력 샘플레이트를 48 kHz로 바꾼다. |
| libFLAC | 1.5.0(`1.5.0` 태그) | `flac/flac-src` | libogg 없이(`WITH_OGG=OFF`) FLAC 네이티브 스트림만 만든다. 어셈블리·AVX 최적화와 멀티스레딩은 끈다. |

빌드에서 알아둘 점은 다음과 같다.

- Emscripten 4.0.23에서 이전 SDK의 5 MiB 스택 크기를 명시한다. libvorbis 인코딩에는 기본 64 KiB 스택이 부족하다.
- SDK나 코덱 소스가 바뀌면 네이티브 빌드를 다시 구성한다. 생성물을 모두 비우려면 `make -C packages/wasm-media-encoders clean`을 실행한다.

### 산출물 정리

`./clean.sh`는 다시 만들 수 있는 것을 모두 지운다. `pnpm clean`도 같은 스크립트를 실행한다.

| 명령 | 지우는 것 |
| --- | --- |
| `./clean.sh` | `dist`, `.turbo`, Vite 캐시, `*.tgz`, `node_modules`, 완성된 WASM(`wasm/`, `src/wasm/build*`), 코덱 네이티브 빌드 캐시(`src/wasm/build-codecs`) |
| `./clean.sh --keep-wasm` | 위에서 완성된 WASM과 네이티브 빌드 캐시를 남긴다 |
| `./clean.sh --keep-deps` | 위에서 `node_modules`를 남긴다 |

`--dry-run`을 붙이면 지우지 않고 대상과 크기만 출력한다. `_tmp/`와 `.env*.local`은 지우지 않는다.

**WASM을 다시 만들려면 Emscripten이 필요하다.** `emcc`가 없는 호스트에서 `./clean.sh`를 실행하면 개발 이미지에서 다시 빌드하기 전까지 `pnpm dev`와 테스트를 실행할 수 없다. 호스트에서 `pnpm dev`를 계속 쓰려면 `--keep-wasm`을 준다.

지운 뒤 다시 만드는 순서는 다음과 같다. `emcc`가 있으면 `pnpm install --frozen-lockfile` 뒤 `pnpm dev` 또는 `pnpm build`로 끝난다. 없으면 개발 이미지에서 빌드한다. 코덱 라이브러리를 처음부터 컴파일하므로 캐시가 있을 때보다 오래 걸린다.

```sh
docker build -t wasm-media-encoders-dev .devcontainer
docker run --rm --user "$(id -u):$(id -g)" \
  -e CI=true -e HOME=/tmp -e EM_CACHE=/tmp/emscripten-cache \
  -v "$PWD:/workspace" -w /workspace wasm-media-encoders-dev \
  sh -ec 'pnpm install --frozen-lockfile && pnpm build'
```

rootless Podman에서는 `--user "$(id -u):$(id -g)"` 대신 `--userns=keep-id`를 쓴다. 컨테이너가 만든 `node_modules`는 호스트와 경로가 달라, 호스트에서 쓰기 전에 `pnpm install --frozen-lockfile`을 한 번 더 실행한다.

### vendor 문자열과 서브모듈 갱신

WASM 바이트는 서브모듈의 git 메타데이터(태그 유무, 얕은 clone, git 설치 여부)에 기대지 않는다.

- 배경: libopus와 libFLAC의 CMake는 `git describe`로 vendor 문자열(OpusTags, FLAC VORBIS_COMMENT)을 정한다. 태그 없이 얕게 받은 서브모듈에서는 `libopus unknown`과 `reference libFLAC git-<해시> <날짜>`가 돼 스냅샷이 어긋난다. 그래서 `Makefile`이 두 CMake에서 git을 끈다.
- libopus: 버전은 `packages/wasm-media-encoders/vendor-versions.json`의 `opus.packageVersion`이 원본이고 `Makefile`이 CMake에 넘긴다.
- libFLAC: 문자열은 소스(`project(FLAC VERSION ...)`, `format.c`의 날짜)에서 나온다. `flac.vendorString`은 그 기대값이다.
- 검사: `opus.test.ts`와 `flac.test.ts`가 출력의 vendor 문자열을 이 값과 대조한다. `vendor-versions.test.ts`는 서브모듈의 `HEAD`와 `commit`을 대조한다.

**Opus나 FLAC 서브모듈을 올릴 때는 다음 세 곳을 함께 바꾼다.**

1. `vendor-versions.json`의 해당 항목(버전 또는 문자열과 `commit`)
2. `scripts/lib/third-party.mjs`의 버전
3. 이 절의 표에 적힌 버전
