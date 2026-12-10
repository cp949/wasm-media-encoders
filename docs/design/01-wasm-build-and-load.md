# 01. WASM 빌드와 로딩

## 빌드 책임

- `packages/wasm-media-encoders/Makefile`은 LAME, libogg, libvorbis, libopus, libFLAC을 Emscripten으로 컴파일한다. libogg는 Vorbis와 Opus가 공유한다. SDK와 소스가 바뀌면 네이티브 빌드 디렉터리를 구분한다.
- WASM 바이트는 서브모듈의 git 메타데이터(태그, 얕은 clone, git 설치 여부)에 기대지 않는다. libopus·libFLAC의 CMake가 `git describe`로 정하는 vendor 문자열을 `Makefile`이 막고, libopus 버전은 `packages/wasm-media-encoders/vendor-versions.json`에서 받는다. 근거와 서브모듈을 올릴 때의 절차는 루트 `README.md`의 "코덱과 빌드"에 있다.
- `tsdown.config.ts`는 WASM 빌드 뒤에 기본·메타데이터·Worker·MP3·Vorbis·Opus·FLAC ESM과 선언을 생성한다. `loadCodec()`을 부를 때 ESM 엔트리에 상대적인 WASM 경로를 사용한다. 브라우저는 선택한 코덱의 WASM을 요청하고 Node.js는 그 파일을 읽는다.
- 코덱 사실은 `packages/wasm-media-encoders/codecs.json`이 원본이다. `scripts/generate-codecs.mjs`가 C 파라미터 헤더(`src/wasm/generated/`), JS 배치(`src/generated/layouts.ts`), 메타데이터(`codec-info.ts`), 코덱 정의(`src/codecs/<코덱>.ts`), entry(`src/entries/<코덱>.ts`), `codecs.mk`, `package.json`의 `exports`를 생성하고, `pnpm check:generated`(`pnpm verify`에 포함)가 생성물이 원본과 같은지 검사한다. `./codecs`와 `./worker`의 `exports`는 생성기에 고정 키로 들어 있고 원본은 `src/entries/codecs.ts`, `src/entries/worker.ts`다.
- 공개 경로는 기본 엔트리, `/codecs`, `/worker`, `/mp3`, `/vorbis`, `/opus`, `/flac`, `/wasm/mp3.wasm`, `/wasm/vorbis.wasm`, `/wasm/opus.wasm`, `/wasm/flac.wasm`이다. 저장소의 소비자는 ESM 데모다. Chrome 75를 타깃으로 하는 ESM과 Node.js 22.18 이상에서 같은 엔트리를 사용한다. [ADR-0001](../adr/0001-chrome-75-browser-floor.md)

## 로딩과 인코딩

1. `loadCodec(name, { wasm, signal })`는 코덱 정의의 `loadDefaultWasm()`으로 기본 WASM을 얻거나 호출자가 지정한 WASM을 쓴다. `src/wasm/load.ts`의 `loadModule`이 URL, WASM 바이트, 컴파일된 `WebAssembly.Module`을 처리한다. URL은 `response.ok`를 확인하고, `Content-Type`이 `application/wasm`이고 `compileStreaming`이 있으면 스트리밍 컴파일을, 아니면 바이트로 읽어 `compile`한다. 기본 WASM 경로는 코덱 정의 파일(`src/codecs/`)이 `new URL("../../wasm/<코덱>.wasm", import.meta.url)`로 직접 적는다. 번들러는 이 형태를 보고 WASM을 asset으로 복사하므로, 이 경로는 코덱 정의 파일에만 두고 `src/codecs/`와 `dist/es/`에서 패키지 루트까지 깊이를 같게 유지한다.
2. `src/codec-entry.ts`의 `makeLoadCodec`이 모듈을 컴파일한 뒤 프로브 인스턴스를 하나 만들어 `src/wasm/session.ts`의 `checkCompatibility`로 검사하고(프로브는 버린다) `LoadedCodec` 핸들을 반환한다. 검사 순서는 `abi_version()` → `_initialize()` → `codec_id()` → `params_size()` → `params_schema()`이다. 불일치는 `wasm-incompatible`이다. ABI가 다른 WASM의 초기화 루틴은 다를 수 있어 `_initialize()` 전에 ABI를 확인한다. MIME은 코덱 사이에서 겹칠 수 있으므로 잘못된 WASM을 거르는 기준은 `codec_id()`다.
3. `handle.createSession(options)`는 코덱 옵션 모듈(`src/codecs/<코덱>-options.ts`)로 채널 수·샘플레이트(`src/wasm/params.ts`의 `commonParams`)와 코덱 옵션을 검증하고 기본값을 채워 C 구조체 바이트로 직렬화한다. 옵션 오류는 인스턴스를 만들기 전에 `invalid-option`으로 거부한다. 이어 모듈에서 새 인스턴스를 비동기로 만들고(`instantiateReady`) `openSession`이 WASM 호출, 메모리 접근, PCM 형식 검증과 세션 상태를 담당한다. 임시 파라미터 메모리는 초기화 성공 여부와 관계없이 해제한다. 인스턴스 생성이 비동기인 이유는 Chromium 75·84 메인 스레드가 4 KB를 넘는 모듈의 동기 `new WebAssembly.Instance`를 거부하기 때문이다([04 문서](04-api-redesign.md)).
4. `encode()`는 채널 수와 길이가 일치하는 PCM을 인코딩한다. 입력 길이에는 제한이 없다. C의 PCM·출력 버퍼는 한 번에 받은 프레임 수만큼 커지고 세션이 끝날 때까지 줄지 않으므로, `encode()`는 입력을 `maxPcmBlockFrames`(16,384프레임) 단위로 나눠 WASM에 넣고 출력을 합쳐 반환한다. 이 상한은 `src/wasm/session.ts`에만 둔다. 입력 검증 실패(`invalid-pcm`) 뒤에는 다시 쓸 수 있고, 그 밖의 오류 뒤 세션은 해제만 할 수 있다.
5. `finish()`는 코덱의 남은 출력과 패치를 `{ tail, patches }`로 한 번만 반환한다. `dispose()`는 네이티브 핸들을 한 번만 해제하고 WASM 인스턴스에 대한 세션 참조를 끊는다. `encode()`와 `finish()`는 WASM 메모리에서 한 번 복사한 출력을 반환한다.
6. `handle.encodeAudio(options)`(`src/encode-audio.ts`)는 같은 세션에 PCM을 최대 16,384프레임씩 전달하고, 청크마다 `onProgress`에 누적 프레임 수를 알린다. 청크 크기는 WASM 블록 상한을 그대로 써서 `encode()`가 청크를 다시 나누지 않게 한다. `signal`이 있으면 블록마다 취소를 확인하고 30 ms마다 이벤트 루프에 양보한다. 성공과 실패 양쪽에서 세션을 해제하고 성공 시 출력 청크를 이어 패치를 적용한 바이트와 형식 필드를 반환한다. Worker 서버(`src/worker/serve.ts`)는 `encodeAudio`에 위임하고 진행률과 결과를 중계한다.

## 호환 조건

- 모든 WASM은 `minify_graph.json`의 export와 JS 로더가 제공하는 import 계약을 공유한다. 이 파일이 `wasm-metadce`의 root이므로 새 필수 export는 C 래퍼의 `EMSCRIPTEN_KEEPALIVE`와 함께 여기에도 더해야 한다. 빠지면 빌드가 성공하고 로드한 뒤 `is not a function`으로 실패한다.
- Ogg 컨테이너로 출력하는 코덱은 `src/wasm/ogg_out.h`의 `OGG_OUT`(첫 멤버가 `ENC_BUFFERS`)으로 페이지를 출력 버퍼에 붙인다.
- C의 PCM·출력 버퍼는 `src/wasm/enc_buffers.h`의 `ENC_BUFFERS`가 맡는다. 두 버퍼 모두 줄지 않고, 출력 버퍼는 2배씩 늘며 `INT_MAX`를 넘지 않는다. 두 코덱이 같은 구현을 쓴다.
- 현재 ABI 버전은 `4`다. 버전 2는 `codec_id()` export를, 버전 3은 `enc_patch_size()`와 `enc_get_patches()` export를 필수로 추가했다. 버전 4는 `COMMON_PARAMS`에 `flags`를 더하고 `params_size()`와 `params_schema()`를 필수 export로 두며 `mime_type()`을 없앴다. 패치 계약은 [종료 후 패치 계약](03-post-finish-patches.md), ABI 4의 결정은 [04 문서](04-api-redesign.md)에 있다. 이 버전은 필수 export, 파라미터 배치, 반환값과 메모리 계약을 나타낸다. 호환되지 않는 변경 시 `src/wasm/abi.h`의 반환값과 `src/wasm/session.ts`의 기대값을 함께 올린다. ABI 버전이 없거나 다르면 Emscripten 초기화 전에 `wasm-incompatible`을 던진다.
- 파라미터는 little-endian이다. 모든 코덱이 채널 수, 입력 샘플레이트, `flags`(`noPatches` 비트)를 32비트 필드로 앞의 12바이트에 둔다. 전체 크기는 MP3 24바이트, Vorbis 20바이트, Opus 36바이트, FLAC 20바이트다. 구조체 정의는 `codecs.json`에서 생성한 C 헤더가 가지며 C 컴파일 시 크기와 필드 오프셋을 검사한다. JS는 로드 시점에 `params_size()`와 `params_schema()`(필드 이름·순서·타입·enum의 FNV-1a 32비트 해시)를 생성한 배치와 비교한다.
- WASM 세션은 `WasmEncoderExports` 모양을 seam으로 쓴다. 실제 인스턴스와 테스트의 fake export(`src/__tests__/fakeWasm.ts`)가 같은 자리에 들어간다. fake로 할당 실패와 음수 반환 경로를 검증한다.
- Opus는 `src/wasm/opus/opus_enc.c`가 RFC 7845 Ogg 캡슐화를 맡는다. 입력은 8000~192000 Hz의 정수이며(범위 밖은 JS `opusOptions.serialize`가 먼저 거부), 20 ms 프레임 단위로 모아 인코딩한다. libopus가 직접 받는 8/12/16/24/48 kHz는 그대로 인코딩하고, 그 밖의 값은 래퍼가 SpeexDSP `resample.c`(품질 5)로 48 kHz로 바꾼 뒤 인코딩한다. 리샘플러는 `speex_resampler_skip_zeros`로 필터 지연을 보정해 첫 출력이 첫 입력과 정렬된다. granule position은 항상 48 kHz 기준이며 `pre_skip`은 libopus의 lookahead를 48 kHz로 환산한 값이다. `finish()`는 리샘플러에 남은 꼬리를 0 입력으로 밀어낸 뒤 입력 길이에 맞춰 0 패딩 프레임을 추가하고, 마지막 패킷의 granule을 `pre_skip + round(입력 프레임 × 48000/샘플레이트)`로 정해 디코더가 입력 길이에 해당하는 프레임을 낸다. 리샘플러가 더 낸 프레임은 버린다. OpusHead의 입력 샘플레이트에는 원래 샘플레이트를 적는다.
- FLAC은 `src/wasm/flac/flac_enc.c`가 libFLAC 스트림 인코더(`init_stream`)를 감싼다. 출력 청크를 이미 내보냈으므로 seek·tell 콜백은 가상 위치만 옮기고, `finish()`가 STREAMINFO를 고쳐 쓰는 호출은 출력에 붙이지 않고 패치로 모은다([종료 후 패치 계약](03-post-finish-patches.md)). 패치를 적용하지 않은 출력은 총 샘플 수와 MD5가 0(알 수 없음)이고 디코더는 이를 허용한다. `patchable`이 기본(`true`)이면 MD5를 계산하고, `patchable: false`(`flags.noPatches`)이면 MD5 계산과 seek·tell 콜백을 생략한다. 검증 디코더는 끈다. 입력 float은 래퍼가 `bitDepth`의 정수로 바꾼다(반올림 규칙은 패키지 README의 옵션 표).
- `flac.wasm`은 libFLAC의 `finish()`·`delete()`가 FILE 닫기 경로를 참조해 `fd_close`·`fd_seek`·`fd_read` import가 남는다. 인코더는 파일을 열지 않으므로 로더가 EBADF를 반환하는 스텁을 제공하고, `scripts/check-browser-floor.mjs`의 import 허용 목록에도 이 세 개가 있다.
- Opus와 Vorbis는 둘 다 MIME이 `audio/ogg`다. 코덱 판정은 `codec_id()`가 하므로 한 코덱의 WASM을 다른 코덱 이름으로 열면 거부한다.
- WASM의 `version()`은 바이너리의 빌드 정보를 제공한다. 로더는 ABI 버전, 코덱 식별자, 파라미터 크기와 스키마로 호환성을 판단한다.
- Emscripten 스택 크기는 5 MiB를 유지한다. 64 KiB 기본값에서 libvorbis 인코딩 도중 메모리 범위 오류가 재현됐다.
- 생산 WASM의 명령을 MVP 기능으로 제한한다. `wasm-metadce`는 MVP 기능 범위에서 검증한다.

## 데모 Worker

- 메인 스레드는 파일을 읽고 `AudioContext.decodeAudioData()`로 PCM을 얻는다. 디코딩한 채널의 버퍼를 `transfer: true`로 Worker에 넘긴 뒤 입력 오디오를 다시 사용하지 않는다.
- Worker 파일은 `serveEncoder(loaders)`만 호출한다. 메인 스레드는 `createEncodeClient`로 Worker 하나를 재사용하고, 진행률과 취소(`AbortSignal`)를 클라이언트에 맡긴다. 결과의 `mimeType`·`extension`으로 `Blob`과 다운로드 이름을 만든다.
- 취소는 협력 취소다. 클라이언트가 즉시 거부하고 서버가 30 ms 안에 인코딩을 멈춰 세션을 해제한다. Worker 오류가 나면 클라이언트가 Worker를 버리고 다음 요청에서 다시 만든다.
- 데모 production 빌드는 Chrome 75에서 실행되는 classic Worker를 생성한다. Chrome에서 module Worker 지원은 80부터다. [Chrome 개발자 문서](https://web.dev/articles/module-workers)

## 코덱 entry와 번들 격리

- 기본 entry(`@cp949/wasm-media-encoders`)는 모든 코덱 정의를 생성된 `src/generated/registry.ts`의 `loaders` 표로 묶는다. 코덱별 entry(`/mp3`, `/vorbis`)는 `makeCodecEntry`로 자기 코덱 정의 하나만 받는다. `/codecs`(메타데이터)와 `/worker`는 코덱 정의를 import하지 않는다. 소비 앱이 코덱별 entry만 import하면 다른 코덱의 JS와 WASM 파일이 번들 결과물에 들어가지 않는다.
- 이 격리는 코덱 정의 파일끼리, 그리고 core가 코덱 정의를 import하지 않는 것에 기대어 있다. `scripts/check-package.mjs`가 설치한 tarball에서 코덱별 entry의 정적 import 그래프에 다른 코덱의 WASM 파일명이 없는지, `/codecs`와 `/worker`의 그래프에 어떤 WASM 파일명도 없는지 확인한다.
- 소비 앱 번들은 Vite 8.4.2로 직접 빌드해 확인했다. `/mp3`는 `mp3.wasm`만, `/vorbis`는 `vorbis.wasm`만 출력하고, 기본 entry는 둘 다 출력한다.

## 코덱 추가 절차

1. C 래퍼(`src/wasm/<코덱>/`)와 Makefile 대상을 추가한다. C 래퍼는 `enc_init`, `enc_encode`, `enc_flush`, `enc_free`만 구현하고 `src/wasm/generated/<코덱>_params.h`의 `PARAMS`를 쓴다. `CFG`의 첫 멤버를 `ENC_BUFFERS`로 두면 PCM·출력 버퍼의 증가 규칙과 `enc_get_pcm`·`enc_get_out_buf` export를 `src/wasm/enc_buffers.h`에서 받는다. 고정 프레임 크기를 요구하는 코덱의 입력 모으기는 그 코덱 래퍼의 책임이다. Makefile에는 코덱 라이브러리 빌드 규칙, `native_key`의 소스 경로, 코덱 WASM 대상의 `includes`·의존 라이브러리·소스를 더한다. `wasm_output` 목록은 `codecs.mk`가 생성하고, `codec_id()`·`params_size()`·`params_schema()`는 생성 헤더에서 온다.
2. `codecs.json`에 코덱 항목(이름, `mimeType`, `mimeTypeWithCodecs`, `extension`, 파라미터 필드와 enum)을 더하고 `pnpm gen:codecs`를 실행한다. C 헤더, JS 배치, 메타데이터, 코덱 정의, entry, `package.json`의 `exports`가 생성된다. 코덱 옵션 이름은 `signal`, `onProgress`, `pcm`, `transfer`, `wasm`, `codec`, `channels`, `sampleRate`, `patchable`을 쓸 수 없다(타입 검사가 막는다).
3. 코덱 옵션 module(`src/codecs/<코덱>-options.ts`)을 추가한다. `commonParams`로 공통 필드를 검증하고 `writeParams(layouts.<코덱>, {...})`로 직렬화한다. 생성된 코덱 정의가 이 파일의 `<코덱>Options.serialize`를 import한다.
4. `scripts/lib/codecs.mjs`의 `sampleRates`에 기본값이 아닌 입력 샘플레이트만 더한다. 코덱 목록은 `codecs.json`에서 읽는다. 코덱별 허용 오차는 `scripts/test-decoder.mjs`에 코덱마다 정한다.
5. 데모에서 고르게 하려면 `apps/demo/src/formats.ts`의 `labels`와 `apps/demo/src/codec-options.ts`의 `panels`(코덱별 옵션 화면)에 항목을 더한다. 코덱이 빠지면 컴파일 오류가 난다.
6. 코덱 라이브러리의 라이선스 원문을 `packages/wasm-media-encoders/THIRD-PARTY-LICENSES`에 그대로 옮기고 `scripts/lib/third-party.mjs`에 항목을 더한다. 제목은 `<이름> (<wasm 파일들>)` 형식이다. 서브모듈을 올릴 때도 원문과 버전을 함께 갱신한다. 어긋나면 `scripts/check-package.mjs`가 실패한다.
