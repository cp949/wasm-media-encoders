# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-11

### Added

- 16비트 PCM WAV를 저장하는 단발 API `encodeWav()`와 Opus의 오디오 전용 WebM 출력 옵션 `container: "webm"`. 데모에서 두 형식 모두 선택할 수 있다.

## [1.1.0] - 2026-12-10

### Added

- `applyPatches()`가 이어 붙인 `Uint8Array` 외에 `encode()`와 `finish().tail`이 반환한 순서의 청크 목록(`readonly Uint8Array[]`)도 받는다. 청크를 이어 붙이지 않고 각 청크를 제자리에서 고치며, 패치가 청크 경계에 걸쳐도 쓴다. 범위를 벗어난 패치가 있으면 아무것도 쓰지 않고 `invalid-patch`로 던지는 규칙은 같다.

### Fixed

- `mp3.wasm`의 `enc_init`이 샘플레이트 0과 2^31 이상을 거부하고, VBR 품질이 NaN이면서 비트레이트가 0인 파라미터를 거부한다. `opus.wasm`의 `enc_init`은 정의되지 않은 enum 값을 기본값으로 바꾸지 않고 거부한다. 모두 JS 옵션 검증을 거치지 않고 WASM을 직접 호출할 때만 닿는 경로이며, 공개 API의 인코딩 출력은 1.0.0과 바이트까지 같다.
- WASM 빌드가 서브모듈의 git 태그 유무에 따라 달라지지 않는다. libopus와 libFLAC의 vendor 문자열을 `git describe` 대신 고정된 버전에서 만든다.

## [1.0.0] - 2026-12-10

### Added

- Opus 옵션 `complexity`(0~10), `bitrateMode`(`cvbr`·`vbr`·`cbr`), `signalType`(`auto`·`voice`·`music`). 생략하면 libopus 기본값(복잡도 10, 제한된 가변 비트레이트, 자동)이라 기존 출력과 바이트까지 같다. 내부 파라미터 구조체가 20바이트에서 32바이트가 됐고 ABI 버전은 그대로다.
- `finish()`가 반환하는 `patches`와 `applyPatches()`. 이미 내보낸 출력의 앞쪽 바이트를 덮어쓰는 패치를 전달한다. MP3(Xing/Info 태그)와 FLAC(STREAMINFO)이 패치를 만든다.
- `loadCodec(name, { wasm, signal })`와 `LoadedCodec` 핸들. 컴파일·호환성 검사를 1회로 묶고 `createSession()`(세션마다 새 인스턴스, 비동기)과 `encodeAudio()`를 제공한다.
- 공통 옵션 `patchable`(기본 `true`). `false`면 MP3 Xing/Info 태그 프레임과 FLAC MD5 계산을 생략한다. 패치를 적용하지 않는 소비자의 빈 프레임과 MD5 비용을 없앤다.
- `@cp949/wasm-media-encoders/codecs`: 코덱별 `mimeType`, `mimeTypeWithCodecs`, `extension`. `encodeAudio` 결과와 세션도 같은 필드를 가진다.
- `@cp949/wasm-media-encoders/worker`: `serveEncoder()`와 `createEncodeClient()`. 진행률과 `AbortSignal` 취소를 지원하고 Worker 서버는 요청을 순서대로 처리한다.
- `EncoderError`와 `code`(`invalid-option`, `invalid-pcm`, `invalid-state`, `unsupported-codec`, `wasm-load-failed`, `wasm-incompatible`, `encoder-init-failed`, `encode-failed`, `out-of-memory`, `invalid-patch`, `aborted`, `worker-failed`). `recoverable`은 같은 세션을 계속 쓸 수 있는지를 나타낸다.
- `encodeAudio`의 `signal`. 취소하면 `aborted`로 거부하고 세션을 해제한다.
- Opus가 8000~192000 Hz의 모든 정수 샘플레이트를 받는다. libopus가 직접 받지 않는 값은 SpeexDSP 리샘플러로 48 kHz로 바꾼다. 이전에는 8000, 12000, 16000, 24000, 48000이 아니면 예외를 던졌다.
- FLAC 인코더(`@cp949/wasm-media-encoders/flac`, `@cp949/wasm-media-encoders/wasm/flac.wasm`). 16·24비트와 압축 수준 0~8을 지원한다. STREAMINFO의 총 샘플 수, MD5, 최소·최대 프레임 크기는 `finish()`가 반환하는 패치를 적용해야 채워진다. 패치를 적용하지 않은 출력은 총 샘플 수와 MD5가 0(알 수 없음)이다.
- Ogg Opus 인코더(`@cp949/wasm-media-encoders/opus`, `@cp949/wasm-media-encoders/wasm/opus.wasm`). 입력 샘플레이트는 8000, 12000, 16000, 24000, 48000 Hz만 받는다.

### Changed

- 하위 호환을 깨는 공개 API 재설계다. `createEncoder(options)`를 `loadCodec(name)`과 `handle.createSession(options)`로 나눴다. `write()`는 `encode()`가 됐고 `finish()`는 `{ tail, patches }`를 반환하며 `patches()`는 없어졌다. 세션·`encodeAudio` 옵션에서 `codec`과 `wasm`이 빠졌다(`wasm`은 `loadCodec` 옵션). `encodeAudio`는 `Uint8Array` 대신 `{ bytes, mimeType, mimeTypeWithCodecs, extension }`을 반환한다. 설계 근거는 `docs/design/04-api-redesign.md`.
- 모든 오류가 `EncoderError`다. 메시지 문자열 대신 `code`로 분기한다.
- Opus 옵션 `signal`을 `signalType`으로 바꿨다. `encodeAudio`의 취소용 `signal`(`AbortSignal`)과 이름이 겹쳤다.
- `loadWasm`이 `response.ok`를 확인해 404를 `wasm-load-failed`로 알리고, MIME이 `application/wasm`이 아니면 `compileStreaming` 대신 바이트로 읽어 컴파일한다.
- 코덱 사실(파라미터 필드, MIME, 확장자)은 `codecs.json` 한 곳에서 생성한다(`pnpm gen:codecs`, `pnpm check:generated`).
- MP3 출력의 첫 프레임이 LAME Xing/Info 태그 프레임이다. `patchable: true`(기본)에서 `finish()`가 반환하는 패치를 적용하면 VBR MP3의 컨테이너 길이와 인코더 지연·패딩이 채워져 플레이어가 길이를 정확히 읽는다. 패치를 적용하지 않으면 맨 앞에 빈 프레임이 하나 있다(`patchable: false`로 없앤다). 48 kbit/s 스테레오처럼 LAME이 태그를 쓰지 않는 CBR 설정은 이전과 출력이 같다.
- 패키지에 `THIRD-PARTY-LICENSES`를 포함한다. WASM에 정적으로 들어가는 LAME(LGPL), libogg, libvorbis, libopus, libFLAC, musl·Emscripten 런타임의 라이선스 원문과 소스 위치를 담는다.
- WASM ABI가 4로 올랐다. `codec_id`, `enc_patch_size`, `enc_get_patches`(ABI 3)에 더해 `params_size`, `params_schema` export가 필수이고, 공통 파라미터에 `flags`가 생겼으며 `mime_type` export는 없어졌다. 로더는 파라미터 크기와 스키마 해시가 다르면 `wasm-incompatible`로 거부한다. 이전 ABI의 WASM은 로드할 수 없다.
- `@cp949/wasm-media-encoders/wasm/ogg.wasm`을 `@cp949/wasm-media-encoders/wasm/vorbis.wasm`으로 바꿨다.

## [0.7.0] - 2024-05-24

### Added

- Ability to set output sample rate for the LAME encoder (#11)

### Changed

- Changed the internal WASM API, so added error checking for mismatched JS/WASM binaries
- This package (except for UMD and esnext builds) now depends on `@swc/helpers` instead of `@babel/runtime`

### Developer changes

- Build toolchain upgraded to Node 20, Yarn 4, SWC, and vitest

## [0.6.4] - 2021-10-16

### Fixed

- Fixed issue where encoding large MP3s could potentially fail

## [0.6.3] - 2020-11-11

### Fixed

- Fixed issue where OGG encoding took ~10x too long

## [0.6.2] - 2020-11-09

### Added

- Untranspiled JS is now available via `wasm-media-encoders/esnext`

### Fixed

- The `browser` and UMD entries are now correctly transformed with Babel to support [all browsers that support WASM](https://caniuse.com/wasm). `@babel/runtime` is now a dependency for the `browser` entry.

## [0.6.1] - 2020-11-05

### Changed

- Browsers will now use `WebAssembly.instantiateStreaming()` for data URIs as well (if available).

### Removed

- `fetch()`ing from non-data URL in Node

## [0.6.0] - 2020-11-04

### Added

- Can now supply a callback to `createEncoder()` to get the compiled `WebAssembly.Module`
- Support for ESM modules in Node

### Changed

- Reduced JS size by about 40%
- Reduced LAME WASM size by about 4%
- Reduced OGG WASM size by about 3%

### Fixed

- Fixed an issue where encoding large buffers would return a detached `ArrayBuffer`.
- Bundling with webpack v4 no longer pulls in a `Buffer` polyfill.
