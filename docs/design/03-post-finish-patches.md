# 종료 후 패치 계약

상태: 구현했다. 공개 API는 [04 문서](04-api-redesign.md)에서 바뀌었다. 이 문서의 `patches()` 메서드는 `finish()`가 반환하는 `{ tail, patches }`로 대체됐고, 아래 "`finish()`가 `{ tail, patches }`를 반환" 반려 근거(모든 호출자의 반환 타입이 깨진다)는 하위 호환을 깨기로 한 재설계에서 무효다. `write()`는 `encode()`가 됐고 ABI는 4다. 패치 오프셋 계약과 블롭 형식은 그대로다. 이 문서의 측정은 FFmpeg 7.0.2 정적 빌드의 `ffprobe`·`ffmpeg`로 했다.

## 문제

`finish()`가 끝나야 알 수 있는 값(총 프레임 수, 바이트 수, MD5)을 스트림 앞쪽 헤더에 적는 형식이 있다. 세션은 청크를 이미 내보냈으므로 헤더를 다시 쓰지 못한다. 현재 두 코덱이 이 값을 비워 둔다.

| 코덱 | 비운 위치 | 비운 방법 |
| --- | --- | --- |
| MP3 | 첫 프레임의 Xing/Info 태그(프레임 수, 바이트 수, TOC, 인코더 지연·패딩) | `src/wasm/lame/lame_enc.c`의 `lame_set_bWriteVbrTag(cfg->gfp, 0)` |
| FLAC | STREAMINFO의 `total_samples`와 MD5 | `src/wasm/flac/flac_enc.c`가 seek 콜백 없이 `init_stream`을 호출하고 `set_do_md5(false)`를 설정 |

### 측정

입력은 44.1 kHz 스테레오 합성 신호(조용한 구간, 화음 구간, 잡음 구간 반복)이고 길이는 3, 30, 120초다. 표의 값은 `ffprobe`가 보고한 길이에서 입력 길이를 뺀 값이다.

| 출력 | 3초 | 30초 | 120초 |
| --- | ---: | ---: | ---: |
| MP3 CBR 128 kbit/s | +0.030 | +0.041 | +0.033 |
| MP3 VBR quality 4 | +0.271 | +23.392 | +93.567 |
| MP3 VBR quality 0 | +0.406 | +37.192 | +147.966 |
| FLAC | 읽지 못함(N/A) | 읽지 못함(N/A) | 읽지 못함(N/A) |
| Vorbis | 0.000 | 0.000 | 0.000 |
| Opus | +0.006 | +0.006 | +0.007 |

- VBR MP3는 입력 내용에 따라 양쪽으로 틀린다. 120초 입력에서 잡음 구간으로 시작하면 61.3초(quality 0), 조용한 구간으로 시작하면 267.9초(quality 0)로 읽힌다.
- 조용한 구간으로 시작하는 120초 입력에서 `ffmpeg -ss 30`과 `-ss 90`으로 자른 뒤 디코딩한 길이는 헤더가 없어도 기대값과 같았다. `ffmpeg`는 시킹 위치를 헤더 없이도 찾는다. 다른 플레이어와 브라우저 `<audio>`의 시킹은 측정하지 않았다.
- Opus의 +0.006초는 `pre_skip` 312프레임(48 kHz)이다. Ogg 컨테이너가 길이를 마지막 granule에서 읽으므로 이 계약의 대상이 아니다.

### 원인 검증

원인이 헤더 부재라는 가정을 두 방법으로 확인했다.

- VBR MP3 120초 파일 두 개를 `ffmpeg -i in.mp3 -c copy -write_xing 1 out.mp3`로 다시 감쌌다. `ffprobe` 길이가 267.868초와 213.300초에서 둘 다 120.033초로 바뀌었다. 이 결과는 FFmpeg가 만든 헤더로 얻었다. LAME의 태그로는 아직 측정하지 않았다.
- FLAC 120초 파일의 STREAMINFO `total_samples`(파일 바이트 21의 하위 4비트와 22~25)를 5,292,000으로 바이트 단위로 고쳤다. `ffprobe` 길이가 N/A에서 120.000초로 바뀌었다.

`ffmpeg -c copy`로 FLAC을 다시 감싼 파일은 길이를 여전히 읽지 못했다. 이 경로는 원인 검증에 쓰지 않았다.

## 결정

### 1. `finish()`는 그대로 두고 `patches()`를 추가한다

```ts
interface OutputPatch {
  /** 지금까지 세션이 내보낸 전체 출력(write·finish 반환값을 이은 바이트열) 안의 절대 위치. */
  offset: number;
  /** offset부터 이 바이트 수만큼을 덮어쓴다. */
  bytes: EncodedBytes;
}

interface EncoderSession {
  // 기존 멤버 생략
  /** finish() 성공 뒤에만 호출한다. 패치가 없는 코덱은 빈 배열을 반환한다. */
  patches(): readonly OutputPatch[];
}

/** 세션 출력을 이어 붙인 바이트열에 패치를 순서대로 적용한다. 범위를 벗어나면 예외를 던진다. */
function applyPatches(output: Uint8Array | readonly Uint8Array[], patches: readonly OutputPatch[]): void;
```

불변식:

- 패치는 덮어쓰기만 한다. 길이를 바꾸거나 바이트를 끼워 넣지 않는다. `offset + bytes.length`는 세션이 내보낸 총 바이트 수 이하다.
- 여러 패치는 반환 순서대로 적용한다. 겹쳐도 된다.
- `patches()`는 `finish()`가 값을 복사해 둔 것을 반환한다. `dispose()` 뒤에도 호출할 수 있고 호출할 때마다 같은 배열을 반환한다.
- `finish()` 전이나 세션이 `failed`일 때 `patches()`는 `Encoder session is <state>` 예외를 던진다.
- `encodeAudio()`는 이어 붙인 결과에 패치를 적용해 반환한다. 반환값은 `Uint8Array.prototype.slice()`로 만든 소유 복사본이므로 제자리에서 고쳐도 WASM 메모리에 영향이 없다.
- 청크를 이미 저장·전송한 소비자가 `patches()`를 적용하지 않아도 출력은 현재처럼 유효하다. 다만 FLAC은 길이를 표시하지 않고 MP3는 길이 정보가 없다.

`applyPatches`는 공개한다. 청크를 모아 저장하는 소비자는 모두 같은 코드를 써야 하고 경계 검사를 빠뜨리면 파일이 깨지기 때문이다. 루트 entry와 코덱별 entry가 모두 내보낸다. 코어에 두므로 코덱 간 import가 생기지 않는다.

### 2. ABI는 3으로 올린다

필수 export 두 개를 추가한다.

| export | 반환 | 의미 |
| --- | --- | --- |
| `enc_patch_size(cfg)` | `int` | 직전 `enc_flush` 뒤 패치 블롭의 바이트 수. 패치가 없으면 0 |
| `enc_get_patches(cfg)` | 포인터 | 패치 블롭의 시작 |

블롭 형식은 `[offset: u32 LE][length: u32 LE][length 바이트]`의 반복이다. 이 형식은 offset을 4 GiB 미만으로 제한한다. 두 코덱의 패치 위치는 모두 스트림 앞쪽이다. C 래퍼는 이를 넘는 offset을 만나면 `enc_flush`가 오류를 반환한다.

- `ENC_BUFFERS`가 패치 버퍼를 소유하고 `enc_buffers_free`가 해제한다. 두 export는 `enc_buffers.h`에 한 번만 정의한다. 그래서 Vorbis와 Opus 래퍼 소스는 바뀌지 않고 다시 빌드만 한다.
- 코덱은 `enc_flush` 안에서만 패치를 더한다. JS 세션은 `enc_flush`를 한 번만 호출하므로 블롭을 따로 비우지 않는다. JS는 `finish()`에서 바로 복사한다.
- 선택적 export로 ABI 2를 유지하는 방안은 택하지 않는다. 패치가 필요한 WASM인데 export가 없는 구버전이 로드되면 길이 정보 없는 파일을 오류 없이 만든다. 버전 불일치로 로드를 거부하는 편이 이 저장소의 기존 규칙(`abi_version` 대조)과 맞는다.
- ABI 2는 태그와 push가 없어 저장소 밖으로 나간 적이 없다. 그래도 로컬에 빌드된 이전 WASM을 `ABI version mismatch. Expected: 3. Loaded: 2`로 거부하게 하려고 번호를 올린다. CHANGELOG의 ABI 항목은 2가 아닌 3으로 갱신한다.

### 3. 코덱별 변경

#### MP3

- `lame_set_bWriteVbrTag(cfg->gfp, 0)`을 제거한다(기본값 1).
- LAME은 첫 프레임 자리에 빈 태그 프레임을 출력에 넣는다(`VbrTag.c`의 `InitVbrTag`가 `add_dummy_byte`로 0을 쓴다). `lame_set_write_id3tag_automatic(cfg->gfp, 0)`이라 이 프레임이 출력의 맨 앞이다.
- `enc_flush`는 `lame_encode_flush` 뒤에 `lame_get_lametag_frame`을 호출한다. 반환 0이면 패치가 없다. 버퍼가 작아 반환값이 `size`보다 크면 버퍼를 늘려 다시 호출한다. 패치는 `{ offset: 0, bytes: 태그 프레임 }`이다. 패치 길이가 이미 내보낸 출력보다 길면 JS 세션이 `Invalid encoder patch`로 거부한다. 패치 길이가 첫 프레임 길이와 같다는 것은 `mp3.test.ts`가 확인한다.
- CBR은 `Info`, VBR은 `Xing` 태그가 된다. 패치를 적용하지 않은 출력에서는 맨 앞에 빈 프레임 하나(44.1 kHz에서 1,152프레임, 26 ms)가 남는다. LAME의 `lame.h`가 이 프레임을 인코딩 뒤 최종 태그로 바꿔 넣으라고 안내하는 것과 같은 구조다. 태그를 모르는 디코더가 이 프레임을 무음으로 재생한다는 것은 가정이다. FFmpeg 7.0.2가 패치 없는 출력을 시작 지연 2,257프레임(빈 프레임 1,152 + 인코더 지연 1,105)으로 디코딩하는 것만 확인했다.
- 태그에는 인코더 지연·패딩이 들어간다. 이를 읽는 디코더는 앞뒤를 잘라 길이가 입력과 같아진다. 아래 "MP3 구현 결과"에서 측정했다.
- LAME은 태그가 프레임 크기에 맞지 않는 CBR 설정에서는 태그를 쓰지 않는다. 이때 `lame_get_lametag_frame`이 0을 반환하고 패치가 없으며, 출력은 이 변경 전과 바이트까지 같다.

#### FLAC

- `FLAC__stream_encoder_init_stream`에 seek·tell 콜백을 넘긴다. seek만 넘기고 tell을 빼면 `INVALID_CALLBACKS`다(`stream_encoder.c`).
- 래퍼는 가상 쓰기 위치 `pos`와 지금까지 내보낸 총 바이트 수 `total`(`uint64_t`)을 유지한다. tell은 `total`을 반환한다. seek은 `pos`를 옮기고 `total`을 넘으면 `ERROR`를 반환한다.
- write 콜백에서 `pos == total`이면 지금처럼 출력에 붙이고 `total`과 `pos`를 늘린다. `pos < total`이면 패치로 기록하고 `pos`만 늘린다. 판별은 위치로 한다. 갱신 쓰기는 `samples = 0`, `current_frame = 0`으로 호출되지만 이 값에 기대지 않는다.
- `FLAC__stream_encoder_finish`는 seek 콜백이 있으면 `update_metadata_`에서 seek+write를 세 번 한다(seek table이 없을 때). MD5 16바이트, `total_samples` 5바이트, min/max framesize 6바이트다. 패치는 세 개다.
- `set_do_md5(false)` 호출과 `flac_enc.c`의 수동 함수 선언을 제거한다. libFLAC의 기본값은 `do_md5 = true`다(`stream_encoder.c`의 `set_defaults_`). MD5 비용은 `scripts/benchmark-encoder.mjs`(Chromium 84, 44.1 kHz 스테레오 600초 입력, 반복 변환 처리량)로 쟀다. 켜기 전 427·438배속, 켠 뒤 391·395배속으로 약 8~11% 낮아졌다. 각각 1~2회 측정이라 실행 간 잡음(약 2.5%)을 감안해야 한다. 절대값이 390배속 이상이라 켠다. 더 큰 비용이 문제가 되면 MD5만 끄고 `total_samples`는 유지할 수 있다.
- STREAMINFO의 `total_samples`는 36비트다. 입력이 2^36 프레임을 넘으면 libFLAC이 `update_metadata_`에서 0을 쓴다. 이 한계는 코드에서 따로 처리하지 않는다.

#### Vorbis, Opus

패치가 없다. `enc_patch_size`가 0을 반환한다. 두 Ogg 형식은 마지막 페이지의 granule이 길이를 정한다(위 측정에서 오차 0과 +0.006초).

## 대안과 반려 이유

| 대안 | 반려 이유 |
| --- | --- |
| `finish()`가 `{ tail, patches }`를 반환 | 모든 호출자의 반환 타입이 깨진다. `patches()`는 기존 호출자를 건드리지 않는다. |
| WASM 안에서 출력 전체를 가상 파일 버퍼로 보관하고 끝에 전체를 반환 | WASM 메모리가 출력 길이만큼 늘어난다. 입력 블록 상한(`maxPcmBlockFrames`)으로 메모리를 묶은 설계와 충돌한다. |
| 두 번 인코딩해 길이를 먼저 구함 | 인코딩 시간이 두 배다. |
| JS에서 Xing 태그를 직접 만듦 | LAME이 쓰는 TOC·CRC·지연 필드를 다시 구현한다. `lame_get_lametag_frame`이 같은 값을 준다. |
| 문서에 한계만 적음 | VBR MP3(공개 옵션 `rateControl`)가 최대 2.2배 길게 읽힌다(120초 입력이 267.9초). 대부분의 MP3 VBR 사용자가 영향을 받는다. |

## 영향받는 곳

| 위치 | 변경 |
| --- | --- |
| `src/wasm/enc_buffers.h`, `src/wasm/common_params.h` | 패치 버퍼, `enc_patch_size`, `enc_get_patches`, `abi_version` 3 |
| `src/wasm/codec.ts` | `wasmAbiVersion`, `WasmEncoderExports`, 누적 출력 길이, `patches()`, 블롭 파싱과 경계 검사, `applyPatches` |
| `src/chunk-encoder.ts` | `encodeAudio`가 결과에 패치를 적용 |
| `src/index.ts`, `src/entries/*.ts`, `src/codec-entry.ts` | `applyPatches`와 `OutputPatch` 내보내기 |
| `src/wasm/lame/lame_enc.c`, `src/wasm/flac/flac_enc.c` | 앞 절의 변경 |
| `src/__tests__/fakeWasm.ts` | 새 export 추가 |
| `src/__tests__/__snapshots__/` | MP3·FLAC 스냅샷 바이트 변경 |
| `scripts/check-package.mjs`, `scripts/test-browser-floor.mjs` | 세션을 직접 쓰고 `finish()` 결과만 검사한다. 출력 검사가 필요한 곳에 `patches()` 적용을 추가 |
| `README.md`(패키지) | 세션 예제에 패치 적용, `applyPatches` 설명 |
| `CHANGELOG.md` | ABI 3, MP3 출력 변경, FLAC STREAMINFO 갱신 |

데모는 `encodeAudio`를 쓰므로 코드 변경이 없다.

## 검증 계획

| 대상 | 방법 |
| --- | --- |
| 계약 | `fakeWasm`으로 패치 블롭 파싱, `finish()` 전 호출, `dispose()` 뒤 호출, 범위를 벗어난 패치, 잘린 블롭을 단위 테스트 |
| MP3 구조 | 첫 프레임이 `Xing`/`Info`인지, 태그의 프레임 수가 독립 파서로 센 프레임 수와 같은지, 바이트 수가 파일 크기와 같은지 |
| FLAC 구조 | STREAMINFO `total_samples`가 입력 프레임 수와 같은지, MD5가 정수화한 입력의 독립 계산값과 같은지 |
| 디코더 | `scripts/test-decoder.mjs`에서 위 측정과 같은 3종 입력에 대해 `ffprobe` 길이 오차를 MP3 CBR·VBR과 FLAC에서 확인. 허용치는 구현 단계의 측정값으로 정한다. |
| 청크 분할 | 세션을 직접 쓴 결과에 `applyPatches`한 것과 `encodeAudio` 결과가 같은지. 쓰기 단위를 바꿔도 같은지 |
| 브라우저 | Chromium 75·84에서 `pnpm test:browser:legacy` |
| 회귀 | Vorbis·Opus 출력 바이트 불변(스냅샷). `pnpm verify`, `pnpm test:decoder` |
| 성능 | MP3와 FLAC의 120초·600초 처리량을 변경 전후로 비교. FLAC은 MD5 켬/끔을 따로 |

## FLAC 구현 결과

- 패치는 3개이고 모두 STREAMINFO 데이터 구간(바이트 8~41) 안에 있다. 쓰기 단위를 바꿔도 출력과 패치가 같다.
- 스냅샷 `test_flac_stereo.flac`(44.1 kHz 16비트 스테레오)와 `test_flac_mono_24bit.flac`(48 kHz 24비트 모노)를 갱신했다. 파일 크기는 그대로고 STREAMINFO 바이트만 바뀌었다.
- 두 파일의 `ffprobe` 길이는 1.000000초다(이전에는 N/A). STREAMINFO MD5는 FFmpeg로 디코딩한 PCM의 MD5와 같다(16비트 `76334681ccbebe9a333a9522b311755f`, 24비트 `55cfd7f1c386efa251a5b1c962c315e4`).
- FFmpeg 7.0.2의 `-err_detect crccheck+explode`는 STREAMINFO MD5를 한 바이트 망가뜨린 파일도 통과시켰다. 이 옵션은 MD5 검증의 근거로 쓰지 않는다. `scripts/test-decoder.mjs`와 `flac.test.ts`가 MD5를 직접 비교한다.
- `FLAC__stream_encoder_finish`가 `update_metadata_`에서 seek+write 3쌍을 호출하는 것은 실제 출력으로 확인했다(패치 3개).

## MP3 구현 결과

- 패치는 하나이고 `offset` 0, 길이는 첫 프레임 길이(128 kbit/s 44.1 kHz에서 417바이트)와 같다.
- CBR은 `Info`, VBR은 `Xing` 태그다. 플래그는 `0xf`(프레임 수, 바이트 수, TOC, 품질)다. `frames`는 태그 프레임을 뺀 오디오 프레임 수이고, `bytes`는 태그 프레임을 포함한 파일 전체 크기다. 두 값은 독립 파서가 센 값과 같다(`mp3.test.ts`).
- 파일 입력의 `ffprobe` 길이다. 입력 120초일 때 패치 전 → 후는 CBR 128 120.059 → 120.033초, VBR quality 4 251.995 → 120.033초, VBR quality 0 288.212 → 120.033초다. 표의 FFmpeg 헤더 결과(120.033초)와 같은 값이다.
- 파일 입력의 FFmpeg 디코딩 길이는 입력과 정확히 같다(오차 +0프레임, 6개 조합). 임펄스로 잰 시작 지연은 패치 후 0프레임, 패치 전 2,257프레임이다.
- 스냅샷 8개 중 6개를 갱신했다(각각 태그 프레임 크기만큼 커짐). `large.mp3`(CBR 48 kbit/s)와 `test_bitrate_8.mp3`는 LAME이 태그를 쓰지 않아 바이트가 같다. 태그를 쓰는 6개는 파일 입력에서 `ffprobe` 길이와 디코딩 길이가 입력 길이와 맞는 것을 확인한 뒤 교체했다.
- LAME이 태그를 쓰는 CBR 조합은 샘플레이트·채널·비트레이트에 따라 불규칙하다. 예를 들어 44.1 kHz 스테레오는 24, 40 kbit/s에 있고 32, 48 kbit/s에 없다(LAME이 낮은 비트레이트에서 출력 샘플레이트를 바꾸기 때문으로 보이나 확인하지 않았다). 이 목록은 계약에 넣지 않는다.
- Chromium 84 벤치마크의 MP3 처리량은 600초 입력에서 x94에서 x91~92이다. 실행 간 잡음 범위다.

## 알려진 한계

- 패치를 적용하려면 소비자가 앞 청크에 임의 접근해야 한다. 이미 네트워크로 보낸 청크에는 적용하지 못한다. 이 경우 FLAC은 이전과 같은 출력(STREAMINFO가 0)을 받고, MP3는 맨 앞에 빈 프레임 하나가 있는 출력을 받는다. 후자는 이전보다 시작이 1,152프레임 늦다.
- ID3v2 태그를 출력에 넣는 기능을 추가하면 MP3 태그 프레임의 위치가 태그 길이만큼 밀린다. 패치 offset은 절대 위치이므로 계약은 그대로다. `lame_get_lametag_frame`의 반환 위치만 다시 계산한다.
- FFmpeg 7.0.2는 파이프 입력에서 컨테이너 길이를 내지 않고, MP3의 끝 패딩도 자르지 못한다(3초 입력에서 +227프레임). 파일 입력에서만 길이가 입력과 같다.
- Safari, 모바일 플레이어, 브라우저 `<audio>`의 길이 표시와 시킹은 측정하지 않았다.

## 구현 순서

커밋 단위는 다음과 같다. 각 단계 끝에 `pnpm verify`를 실행한다.

1. 계약 골격. `ENC_BUFFERS` 패치 버퍼, 두 export, ABI 3, JS의 `patches()`·`applyPatches`, `fakeWasm` 테스트. 두 코덱은 패치를 만들지 않으므로 기존 출력 바이트가 그대로다.
2. FLAC. seek·tell 콜백, MD5 켬, 스냅샷 갱신, 디코더 검증.
3. MP3. LAME 태그, 스냅샷 갱신, `scripts/test-decoder.mjs`의 길이 허용 범위 재설정.
4. README, CHANGELOG, `scripts/check-package.mjs`의 예제와 `docs/design/01-wasm-build-and-load.md`의 ABI 절 갱신.
