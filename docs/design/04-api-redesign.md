# 04. 공개 API와 WASM ABI 재설계

상태: 설계. 기준 커밋은 `c9ff320`이다. 사용처가 없고 원본 프로젝트의 API를 유지하지 않으므로 하위 호환을 두지 않는다. 이 문서가 [01](01-wasm-build-and-load.md)의 로딩·세션 절과 [03](03-post-finish-patches.md)의 `patches()` 결정을 대체한다. 두 문서는 구현 뒤 이 문서를 가리키도록 고친다.

## 풀어야 할 문제

| 번호 | 문제 | 해결 위치 |
| --- | --- | --- |
| 1 | WASM이 파라미터 구조체 크기를 검사하지 않는다. | ABI 4: `params_size()`, `params_schema()` |
| 2 | 패치를 적용할 수 없는 소비자의 MP3·FLAC 출력이 나쁘다. | 공통 옵션 `patchable` |
| 3 | `loadWasm`이 `response.ok`를 확인하지 않고 MIME 불일치 대체 경로가 없다. | `src/wasm/load.ts` |
| 4 | `createEncoder`가 호출마다 fetch·컴파일·인스턴스 생성을 한다. | `loadCodec()`과 `createSession()` 분리 |
| 5 | 코덱 메타데이터가 패키지 밖에 있다. | `CodecInfo`, `codecs` 표 |
| 6 | Worker·취소를 소비자가 직접 만든다. | `@cp949/wasm-media-encoders/worker`, `AbortSignal` |
| 7 | 오류가 `Error`와 문자열뿐이다. | `EncoderError`와 `code` |
| 8 | 코덱 사실이 다섯 곳에 있다. | `codecs.json`과 생성기 |

## 결정 요약

| 항목 | 결정 | 근거 |
| --- | --- | --- |
| 진입점 | `loadCodec(name, { wasm, signal })`이 `LoadedCodec`을 반환하고, 핸들이 `createSession()`과 `encodeAudio()`를 가진다. | 비용이 큰 컴파일을 1회로 묶고 세션마다 인스턴스만 만든다. |
| 세션 생성 | 비동기(`Promise<EncoderSession>`). | Chromium 75.0.3738.0과 84.0.4147.0에서 `new WebAssembly.Instance(module)`이 메인 스레드에서 4 KB 초과 모듈에 `RangeError`를 던지는 것을 실측했다. 동기 생성은 메인 스레드에서 쓸 수 없다. |
| `finish()` | `{ tail, patches }`를 반환한다. `patches()`는 없앤다. | 아래 "finish 반환 형태". |
| 세션 메서드 | `write` → `encode`. `finish`, `dispose`는 유지. | `write`는 싱크에 쓰는 것으로 읽힌다. 이 메서드는 인코딩한 바이트를 반환한다. |
| `patchable` 옵션 | 모든 코덱의 공통 옵션. 기본 `true`. `false`면 MP3는 Xing/Info 자리를 만들지 않고 FLAC은 MD5와 STREAMINFO 갱신을 하지 않는다. | 패치를 못 쓰는 소비자의 비용과 빈 프레임을 없앤다. 소비자는 코덱마다 다른 옵션을 알 필요가 없다. 이름 선택은 아래 "옵션 이름". |
| `wasm` 옵션 | 유지한다. 위치만 세션 옵션에서 `loadCodec` 옵션으로 옮긴다. | 로드와 세션이 분리되면 WASM 입력은 로드의 입력이다. |
| `codec` 판별 유니온 | 세션·`encodeAudio` 옵션에서 없앤다. Worker 요청에서만 `codec` 필드를 쓴다. | 핸들이 코덱을 이미 정했다. 유니온은 로드 시점에만 필요하다. |
| `encodeAudio` 반환 | `{ bytes, mimeType, mimeTypeWithCodecs, extension }`. | Worker 경계를 넘어도 결과가 형식을 스스로 설명한다. 데모의 MIME 표가 필요 없어진다. |
| 최상위 `encodeAudio(codec, ...)` | 두지 않는다. 핸들의 메서드로만 둔다. | 코덱 이름을 받는 최상위 함수는 호출마다 로드하는 현재 문제를 되살린다. 캐시를 라이브러리 전역에 두는 방안은 반려한다. |
| 오류 | `EncoderError`(`code`, `nativeCode?`, `cause?`). | 아래 "오류 체계". |
| Worker | `@cp949/wasm-media-encoders/worker`가 `serveEncoder()`(Worker 쪽)와 `createEncodeClient()`(메인 쪽)를 제공한다. Worker 생성은 소비자가 한다. | Chrome 75는 module Worker가 없다(80부터). 번들러가 Worker를 만드는 방식이 모든 번들러에서 동작한다. |
| 단일 원본 | `packages/wasm-media-encoders/codecs.json`과 생성기 `scripts/generate-codecs.mjs`. | 아래 "단일 원본". |

## 공개 API

```ts
// @cp949/wasm-media-encoders (루트: 모든 코덱)
export function loadCodec<N extends CodecName>(
  name: N,
  options?: LoadOptions,
): Promise<LoadedCodec<CodecOptionsMap[N]>>;
export const codecs: { readonly [N in CodecName]: CodecInfo };
/** 코덱 이름별 `loadCodec`. `serveEncoder()`에 그대로 넘길 수 있다. */
export const loaders: { readonly [N in CodecName]: (options?: LoadOptions) => Promise<LoadedCodec<CodecOptionsMap[N]>> };
export { applyPatches, EncoderError };

// @cp949/wasm-media-encoders/mp3, /flac, /opus, /vorbis (코덱별 entry)
export function loadCodec(options?: LoadOptions): Promise<LoadedCodec<Mp3Options>>;
export const codec: CodecInfo; // 이 코덱의 메타데이터
export { applyPatches, EncoderError };

// @cp949/wasm-media-encoders/codecs (메타데이터만. WASM 경로를 포함하지 않는다)
export const codecs: { readonly [N in CodecName]: CodecInfo };

interface LoadOptions {
  /** 생략하면 패키지의 WASM을 쓴다. */
  wasm?: string | URL | ArrayBuffer | Uint8Array | WebAssembly.Module;
  signal?: AbortSignal;
}

interface AudioFormat {
  readonly mimeType: string; // 예: "audio/ogg"
  readonly mimeTypeWithCodecs: string; // 예: 'audio/ogg; codecs="opus"'
  readonly extension: string; // 점 없이. 예: "opus"
}
interface CodecInfo extends AudioFormat {
  readonly name: CodecName; // "flac" | "mp3" | "opus" | "vorbis"
}

interface LoadedCodec<Options> extends CodecInfo {
  /** 컴파일된 모듈. Worker로 postMessage하거나 다른 곳의 `wasm` 입력으로 넘길 수 있다. */
  readonly module: WebAssembly.Module;
  createSession(options: SessionOptions & Options): Promise<EncoderSession>;
  encodeAudio(options: EncodeAudioOptions<Options>): Promise<EncodedAudio>;
}

interface SessionOptions {
  channels: 1 | 2;
  sampleRate: number;
  /**
   * 기본 true. 청크로 인코딩하는지와 무관하다. 청크를 모아 저장하거나 파일에 쓰면서
   * `finish().patches`를 이미 내보낸 앞쪽 바이트에 적용할 수 있으면 true로 둔다.
   * 이미 보낸 바이트를 다시 쓸 수 없는 소비자(네트워크 전송 등)만 false로 둔다.
   */
  patchable?: boolean;
}

interface EncoderSession extends AudioFormat {
  /** 반환한 바이트는 다음 호출과 해제 뒤에도 보관할 수 있다. */
  encode(pcm: readonly Float32Array[]): Uint8Array;
  /** 한 번만 호출한다. `patches`를 적용하지 않은 출력도 유효하다. */
  finish(): FinishResult;
  dispose(): void; // 여러 번 호출해도 된다.
}
interface FinishResult {
  tail: Uint8Array;
  /** `patchable: false`이거나 패치가 없는 코덱이면 빈 배열이다. */
  patches: readonly OutputPatch[];
}

type EncodeAudioOptions<Options> = Omit<SessionOptions, "channels"> &
  Options & {
    pcm: readonly Float32Array[]; // 채널 수는 pcm.length
    signal?: AbortSignal;
    onProgress?: (encodedFrames: number) => void;
  };
interface EncodedAudio extends AudioFormat {
  bytes: Uint8Array<ArrayBuffer>; // 패치를 적용한 전체 출력
}
```

사용 예:

```ts
import { loadCodec } from "@cp949/wasm-media-encoders/mp3";

const mp3 = await loadCodec(); // fetch + 컴파일 1회
const { bytes, mimeType } = await mp3.encodeAudio({ sampleRate: 44100, pcm, signal });

const session = await mp3.createSession({ channels: 2, sampleRate: 44100, patchable: false });
try {
  send(session.encode(pcm));
  send(session.finish().tail);
} finally {
  session.dispose();
}
```

### 핸들 수명과 동시 사용

- `LoadedCodec`에는 `dispose()`가 없다. 가진 것은 컴파일된 `WebAssembly.Module`과 순수 함수뿐이고 네이티브 자원이 없다. 참조가 사라지면 GC가 회수한다.
- 세션은 자기 인스턴스를 직접 참조한다. 세션이 살아 있는 동안 핸들 참조를 놓아도 된다.
- 세션마다 인스턴스(WASM 메모리)가 따로라 한 핸들의 세션 여러 개를 동시에 쓸 수 있다. 서로의 상태를 공유하지 않는다.
- 인스턴스의 초기 메모리는 338페이지(약 21 MiB)다. 동시에 살아 있는 세션 수에 메모리가 직접 비례한다. 입력 길이에는 비례하지 않는다(블록 상한). `dispose()`를 부르지 않은 세션은 GC까지 메모리를 잡으므로 README에 `try/finally`로 해제하라고 적는다.

### 호출 규칙

- `loadCodec`은 로드 시점에 ABI 버전, 코덱 식별자, 파라미터 크기·스키마를 검사한다. 하나라도 맞지 않으면 `wasm-incompatible`로 거부한다. 검사를 위해 인스턴스를 하나 만들고 버린다(Chromium 75에서 약 4 ms, 아래 측정).
- `createSession`은 컴파일된 모듈에서 인스턴스를 만들고 옵션을 검증한다. 인스턴스마다 WASM 메모리가 따로이므로 세션 여러 개가 서로 영향을 주지 않는다.
- `encode`는 입력을 `maxPcmBlockFrames`(16,384프레임)씩 나눠 넣는다. 메모리가 입력 길이와 무관하게 묶이는 성질은 그대로다.
- `encodeAudio`는 `signal`이 있을 때만 블록마다 `signal`을 확인하고 30 ms마다 `MessageChannel`로 이벤트 루프에 양보한다. 양보는 취소를 관찰하기 위한 것이다. 양보하지 않으면 같은 스레드의 `abort()`와 Worker의 취소 메시지가 루프 안에서 보이지 않는다. `signal` 없이 부르면 양보하지 않아 호출한 스레드를 끝까지 점유한다. 메인 스레드에서는 `signal`을 주거나 Worker를 쓴다(README에 적는다). Worker 서버는 요청마다 내부 `AbortController`를 만들어 항상 `signal`을 넘기므로 항상 양보한다. 양보 비용은 구현 뒤 측정해 "측정" 절에 더한다. `setTimeout(0)`은 쓰지 않는다. 브라우저의 중첩 4 ms 하한과 백그라운드 탭의 1초 하한이 처리량을 깎는다.
- 취소하면 `EncoderError`(`code: "aborted"`, `name: "AbortError"`)로 거부한다. `signal.reason`은 Chrome 98부터라 `cause`로만 싣는다.

## finish 반환 형태

`finish(): { tail, patches }`와 `finish()` + `patches()` 분리를 같은 기준으로 다시 비교했다. 문서 03이 반려한 근거("모든 호출자의 반환 타입이 깨진다")는 호환 제약이 없으므로 무효다.

| 기준 | `{ tail, patches }` | `patches()` 분리 |
| --- | --- | --- |
| 호출 순서 | 값이 `finish()` 반환에만 있어 순서 오류가 없다. | `finish()` 전·`failed`·`dispose()` 뒤의 호출 규칙과 상태 오류가 필요하다. |
| 패치 누락 | 반환값을 구조 분해하면 `patches`가 눈에 띈다. | 호출을 잊어도 타입 오류가 없다. |
| 세션 수명 | 패치가 반환값에 복사돼 세션과 독립이다. | `dispose()` 뒤에도 읽을 수 있어야 해서 세션이 복사본을 들고 있어야 한다. |
| 패치가 없는 호출자 | `finish().tail`로 읽는다. | `finish()`가 바이트를 바로 반환한다. |

`{ tail, patches }`를 택한다. 상태 기계(`patches()`의 상태별 오류)가 사라지고, 패치가 `finish()`의 결과라는 계약이 타입에 드러난다. 비용은 패치가 없는 호출자의 `.tail` 한 단어다.

### 구현 중 바꾼 것

- Opus 옵션 `signal`을 `signalType`으로 바꿨다. `encodeAudio`의 취소용 `signal`(`AbortSignal`)과 이름이 겹쳐 `Options & { signal?: AbortSignal }`가 `never`로 교차되고, Worker 서버가 `{ ...options, signal: controller.signal }`로 값을 덮어썼다. 취소용 `signal`은 `fetch`와 같은 관례라 유지하고, 아직 릴리스하지 않은 Opus 옵션 쪽을 바꿨다. 코덱 옵션 이름이 `signal`, `onProgress`, `pcm`, `transfer`, `wasm`, `codec`, `channels`, `sampleRate`, `patchable`과 겹치면 `makeLoadCodec`의 타입(`RejectReserved`)이 컴파일 오류를 낸다. `reserved-options.test.ts`가 그 오류를 `@ts-expect-error`로 고정한다.
- `checkCompatibility`가 ABI 확인 뒤에 `_initialize`를 부르도록 순서를 지켰다. ABI가 다른 WASM에는 `_initialize`가 없을 수 있어서다. 인스턴스 생성(`instantiate`)과 초기화(`instantiateReady`)를 나눴다.
- Worker 서버를 순차 처리로 정했다(위 "Worker"). 처음 설계는 요청마다 바로 실행했다. 그러면 취소 직후 다음 요청이 이전 세션 해제 전에 세션을 만들 수 있다.

### `applyPatches`의 입력

`applyPatches(output, patches)`의 `output`은 이어 붙인 `Uint8Array` 하나이거나 `encode()`·`finish().tail`이 반환한 순서 그대로의 청크 목록(`readonly Uint8Array[]`)이다. 목록이면 각 청크를 제자리에서 고치고, 범위는 청크 길이의 합이다. 반환값은 없다. 판별은 `ArrayBuffer.isView`로 하므로 `Buffer`와 다른 realm의 `Uint8Array`도 한 버퍼로 다룬다.

목록을 받는 이유는 소비자가 틀리기 쉬운 지점이 "패치를 적용하려고 청크를 한 버퍼로 합치는 단계"이기 때문이다. 합치지 않으면 README 예제의 전체 복사 한 번이 사라지고 `new Blob(chunks, { type })`로 바로 이어진다. 실제 MP3 WASM으로 샘플레이트 4종, 채널 2종, 옵션 15종, 첫 쓰기 7종(0~3000프레임)을 바꿔 일회성으로 측정했다(재현 스크립트는 두지 않았다). 세션이 열린 조합의 패치는 742건이었다. `mp3.test.ts`는 대표 조합(44.1 kHz 스테레오, 옵션 3종, 첫 쓰기 5종)만 고정한다.

- 첫 `encode()`가 1프레임 이상을 받은 636건은 Xing/Info 태그 프레임 전체를 그 청크가 내보냈다. 패치가 청크 경계를 넘은 경우는 0건이었다.
- 첫 `encode()`가 빈 PCM을 받은 106건은 빈 청크를 반환했고 offset 0 패치는 뒤쪽 청크(`finish()`만 부르면 `tail`)에 있었다. 소비자가 "첫 청크에 적용"으로 짜면 `invalid-patch`가 난다. 목록을 넘기면 이 위치를 신경 쓰지 않아도 된다.

`encodeAudio`는 청크 목록에 패치를 적용한 뒤 이어 붙인다. 반환 계약(패치를 적용한 연속된 `bytes`)은 그대로다.

다음은 검토하고 하지 않았다.

| 후보 | 하지 않은 이유 |
| --- | --- |
| 출력 수집기 module(배열에 넣기 → 이어 붙이기 → 패치) | 남는 일이 세 줄이라 interface가 implementation만큼 넓은 얕은 module이 된다. |
| `src/wasm/session.ts`와 `src/patches.ts`의 범위 검사 통합 | 앞의 검사는 WASM이 낸 블롭을 내보낸 바이트 수에 대조하고, 뒤의 검사는 소비자가 넘긴 버퍼에 대조한다. 신뢰 경계가 달라 둘 다 필요하다. |
| 블록 분할 정책을 세션으로 이동 | `encode-audio.ts`가 `maxPcmBlockFrames`로 진행률·취소 간격을 세션의 블록과 맞추는 결합은 의도한 것이다. |
| 채널 수 오류 코드 통일 | 단발 변환은 `pcm`에서 채널 수를 얻으므로 `invalid-pcm`, 세션은 옵션이므로 `invalid-option`이 맞다. |

### 옵션 이름

`streaming`을 먼저 골랐다가 바꿨다. 청크로 `encode()`하면서 청크를 모아 저장하는 소비자도 자신이 "스트리밍"한다고 읽고 `true`를 줄 수 있다. 그러면 패치를 적용할 수 있는데도 VBR MP3의 길이 정보(03 문서에서 120초 입력이 267.9초로 읽힘)를 스스로 잃는다. 옵션이 말해야 하는 것은 사용 방식이 아니라 "출력 앞부분을 다시 쓸 수 있는가"이다.

| 후보 | 판단 |
| --- | --- |
| `streaming: true` | 사용 방식을 말한다. 위 오독이 생긴다. 반려. |
| `rewritable: false`, `seekableOutput: false` | 출력 매체의 성질이다. 이 라이브러리는 매체를 모르고, 패치라는 계약 용어(`patches`, `applyPatches`)와도 이어지지 않는다. 반려. |
| `patchable: false` | 계약 용어와 같다. 기본값이 `true`라 생략한 호출자는 완전한 출력을 받는다. 선택. |

## 오류 체계

```ts
class EncoderError extends Error {
  readonly code: ErrorCode;
  readonly nativeCode?: number; // 코덱 내부 반환값. 진단용이다.
  readonly cause?: unknown;
  /**
   * 같은 세션을 계속 쓸 수 있으면 true. `invalid-pcm`만 true다.
   * 그 밖의 세션 오류(`encode-failed`, `out-of-memory`)는 false이고 `dispose()`만 할 수 있다.
   */
  readonly recoverable: boolean;
}
```
호출자가 안전하게 따를 규칙은 "실패 뒤에는 `dispose()`한다"이다. `recoverable`은 `invalid-pcm`을 고쳐 다시 시도하려는 호출자를 위한 정보다.

| `code` | 발생 |
| --- | --- |
| `invalid-option` | 채널 수, 샘플레이트, 코덱 옵션 값이 범위 밖이다. |
| `invalid-pcm` | PCM 채널 수·길이가 맞지 않다. 이 오류 뒤에도 세션을 쓸 수 있다. |
| `invalid-state` | 해제·종료·실패한 세션을 호출했다. |
| `unsupported-codec` | 로더 표에 없는 코덱 이름이다(JS 호출자·Worker 요청). |
| `wasm-load-failed` | fetch 실패, HTTP 오류 상태, 컴파일 실패. |
| `wasm-incompatible` | ABI 버전, 코덱 식별자, 파라미터 크기·스키마가 다르다. |
| `encoder-init-failed` | 네이티브 `enc_init`이 NULL을 반환했다. |
| `encode-failed` | 네이티브 인코딩이 음수를 반환했다. `nativeCode`에 그 값이 있다. 이 오류 뒤에는 `dispose()`만 할 수 있다. |
| `out-of-memory` | WASM 쪽 버퍼 할당 실패. |
| `invalid-patch` | 패치 블롭이 깨졌거나 `applyPatches`의 범위가 출력을 벗어난다. |
| `aborted` | `signal`로 취소했다. |
| `worker-failed` | Worker 오류나 종료로 요청을 끝내지 못했다. |

메시지는 영어 기술 문장으로 두고 호출자는 `code`로 분기한다. Worker 경계에서는 `{ code, message, nativeCode }`로 직렬화하고 클라이언트가 `EncoderError`로 복원한다. 모든 코덱 entry와 Worker entry가 `EncoderError`를 내보낸다. 코덱 entry 사용자가 오류 클래스를 얻으려고 루트를 import하면 다른 코덱의 WASM 경로가 번들에 들어가기 때문이다.

## WASM ABI 4

| 변경 | 내용 |
| --- | --- |
| `abi_version()` | 3 → 4. |
| `COMMON_PARAMS` | `flags`(u32)를 더해 8 → 12바이트. 비트 0이 `noPatches`이다. 0이면 기본(패치 가능)이라 값이 0인 호출자의 출력이 바뀌지 않는다. 모든 코덱의 `PARAMS`가 4바이트 커진다(MP3 24, Vorbis 20, Opus 36, FLAC 20). |
| `params_size()` | 새 필수 export. C `sizeof(PARAMS)`. |
| `params_schema()` | 새 필수 export. 필드 이름·순서·타입·enum 값을 이은 정규 문자열의 FNV-1a 32비트 해시. |
| `mime_type()` | 제거. MIME은 JS 쪽 사실이고 `codec_id()`가 잘못된 WASM을 거른다. |
| `codec_id()` | 유지. 값은 생성된 헤더에서 온다. |

로드 시 검사 순서는 `abi_version` → `_initialize` → `codec_id` → `params_size` → `params_schema`이다. 이 검사가 `enc_init` 호출보다 앞서므로 크기가 다른 구조체를 읽거나 쓰는 경로가 생기지 않는다.

크기만 검사하지 않고 스키마 해시를 함께 쓰는 이유는 크기가 같은 재배치(예: MP3의 `bitrate`와 `outSampleRate` 교환)를 크기가 잡지 못하기 때문이다. 크기는 오류 메시지에 기대값과 실제값을 싣는 용도로 따로 둔다. `enc_init`에 크기를 넘기는 방식은 택하지 않는다. 로드 시점 검사가 같은 결함을 더 일찍 잡는다.

C 코덱 래퍼는 생성된 `PARAMS` 구조체와 `_Static_assert`를 include한다. 손으로 쓴 구조체와 `offsetof` 단언은 없앤다.

### patchable 의미

| 코덱 | `patchable: true`(기본) | `patchable: false` |
| --- | --- | --- |
| MP3 | `lame_set_bWriteVbrTag(gfp, 1)`. 맨 앞에 빈 태그 프레임을 내고 `finish()`가 태그 패치를 반환한다. | `lame_set_bWriteVbrTag(gfp, 0)`. 빈 프레임과 패치가 없다. 디코더는 인코더 지연·패딩 정보를 얻지 못하고 VBR 길이는 헤더 없이 추정한다. |
| FLAC | seek·tell 콜백과 MD5를 켠다. STREAMINFO 패치 3개를 반환한다. | 콜백 없이 `init_stream`하고 MD5를 끈다. 총 샘플 수와 MD5는 0(알 수 없음)이다. 03 문서의 측정에서 MD5 비용은 처리량의 약 8~11%다. |
| Vorbis, Opus | 영향 없음. | 영향 없음. 패치가 없는 코덱도 같은 옵션을 받는다. |

세분화한 옵션(MP3 `xingTag`, FLAC `md5`)은 두지 않는다. 의도는 "출력을 되돌려 쓸 수 없다" 하나이고, 코덱을 바꿀 때 소비자 코드를 바꾸게 하지 않는다. FLAC에서 `total_samples`만 유지하고 MD5만 끄는 조합이 필요해지면 그때 옵션을 추가한다.

## 단일 원본

`packages/wasm-media-encoders/codecs.json`이 코덱 사실을 가진다.

```jsonc
{
  "common": {
    "fields": [
      { "name": "channelCount", "type": "u32" },
      { "name": "sampleRate", "type": "u32" },
      { "name": "flags", "type": "u32" },
    ],
    "flags": { "noPatches": 1 },
  },
  "codecs": {
    "mp3": {
      "mimeType": "audio/mpeg",
      "mimeTypeWithCodecs": "audio/mpeg",
      "extension": "mp3",
      "fields": [
        { "name": "bitrate", "type": "u32" },
        { "name": "vbrQuality", "type": "f32" },
        { "name": "outSampleRate", "type": "u32" },
      ],
    },
    // flac, opus(enum: application, bitrateMode, signal), vorbis
  },
}
```

필드 타입은 `u32`, `i32`, `f32`다. 필드는 순서대로 이어 붙이고 패딩을 두지 않는다(C는 `packed`). 값 집합이 있는 필드는 `enum`을 가진다. C 이름은 필드 이름을 snake_case로 바꾼 값이다. WASM 파일 이름은 `<name>.wasm`이고 entry 하위 경로와 `codec_id`도 `<name>`이다.

`node scripts/generate-codecs.mjs`(`pnpm gen:codecs`)가 다음을 쓰고, `--check`는 쓰지 않고 디스크와 비교한다. 생성 파일은 저장소에 커밋한다. 타입 검사·린트·Vitest가 빌드 없이 동작해야 하기 때문이다. `pnpm verify`가 `--check`를 먼저 실행한다.

| 생성물 | 내용 |
| --- | --- |
| `src/generated/codec-info.ts` | `codecs` 표와 `CodecName`. WASM 경로 없음. |
| `src/generated/layouts.ts` | 코덱별 필드 오프셋·타입, 크기, 스키마 해시, enum 값, 공통 플래그. enum마다 이름 리터럴 유니온 타입(`OpusApplication`, `OpusBitrateMode`, `OpusSignal`)도 낸다. 코덱 옵션 모듈이 공개 옵션 타입에 쓴다. |
| `src/generated/registry.ts` | 루트 entry의 `CodecOptionsMap`과 코덱 정의 표. |
| `src/codecs/<name>.ts` | 코덱 정의. `new URL("../../wasm/<name>.wasm", import.meta.url)` 리터럴이 여기 있다. |
| `src/entries/<name>.ts` | 코덱별 entry. `tsdown`이 이 디렉터리를 읽는 방식은 그대로다. |
| `src/wasm/generated/common_params.h`, `<name>_params.h` | C `COMMON_PARAMS`, `PARAMS`, `_Static_assert`, enum(enum 필드마다 `*_COUNT` 상수 포함), `CODEC_ID`, `params_size()`, `params_schema()`, `codec_id()`. |
| `codecs.mk` | Makefile이 `include`하는 `wasm_output` 목록. `-DMIME_TYPE`, `-DCODEC_ID` 인자는 없앤다. |
| `package.json`의 `exports` | `./<name>`, `./wasm/<name>.wasm`과 코덱이 아닌 `.`, `./codecs`, `./worker`. 코덱이 아닌 세 키는 생성기에 고정값으로 적혀 있고 `src/index.ts`, `src/entries/codecs.ts`, `src/entries/worker.ts`(손으로 쓴 entry)에 대응한다. 생성기는 `exports` 전체를 다시 쓴다. |

손으로 유지하는 것: 코덱별 옵션 검증·기본값(`src/codecs/<name>-options.ts`, 기존 `src/wasm/*/params.ts`를 옮김), C 인코딩 코드, Makefile의 라이브러리 빌드 규칙, `THIRD-PARTY-LICENSES` 대응, 검증 입력 샘플레이트(`scripts/lib/codecs.mjs`는 이 값만 남기고 나머지를 `codecs.json`에서 읽는다), 데모의 표시 이름.

### enum 값과 C 방어 검사

생성기의 `validate`는 enum 값이 0부터 빠짐없이 이어지는지 검사한다. 이 조건에서 C 래퍼는 범위를 `값 < *_COUNT`로 검사할 수 있다. `*_COUNT`는 헤더의 enum 안에 생성되므로 값을 추가해도 C의 범위 검사를 고치지 않는다. 스키마 해시 입력은 바뀌지 않는다(해시는 `codecs.json`의 필드·enum 값만 읽는다).

enum 이름과 libopus 상수의 대응(`opus_enc.c`의 `opus_application_of`, `opus_signal_of`, `opus_bitrate_mode_of`)은 손으로 쓴다. 각 함수는 `switch`이고 `default`는 거부다. 대응을 빠뜨리면 기본값으로 넘어가지 않고 `enc_init`이 실패한다. `wasm-defensive.test.ts`가 생성된 `enums`의 모든 값이 실제 WASM에서 초기화되는지 확인하므로 빠뜨림은 테스트 실패로 드러난다(`SIGNAL_MUSIC` 대응을 지운 변형에서 1건 실패를 확인했다).

숫자 범위(Opus 샘플레이트·complexity, FLAC 비트 깊이·압축 레벨 등)는 `codecs.json`에 두지 않는다. TS 옵션 모듈과 C `enc_init`에 각각 적고, 두 곳의 경계는 `wasm-defensive.test.ts`의 표가 같은 값으로 맞춘다. TS가 C보다 좁게 막는 값은 표에 이유와 함께 남아 있다(예: Opus `bitrate`는 C가 `OPUS_SET_BITRATE`에 넘기고 libopus가 양수를 범위로 자른다). 라이브러리도 거부하는 값(Opus 채널 0·3, Opus complexity 등)은 C 검사를 지워도 결과가 같아 거부 행이 C 검사의 단독 증거가 아니다. 표 위의 주석이 C 검사만 방어선인 행을 구분한다.

enum 값을 하나 추가할 때 고칠 곳: `codecs.json`, `pnpm gen:codecs` 실행, C의 `opus_*_of`에 `case` 한 줄, TS 옵션 모듈의 설명 주석과 README 옵션 표. TS 유니온 타입과 `serialize`의 값 검사, C 범위 검사는 생성물이 맡는다.

대안 중 "검사만 하고 생성하지 않기"(현재의 `check-package.mjs` 방식)는 어긋남을 잡을 뿐 어긋남을 만들 수 없게 하지 않는다. 파라미터 오프셋은 생성하지 않으면 TS와 C가 따로 적힌다. 반려한다.

## Worker

```ts
// 소비자의 worker 파일
import { serveEncoder } from "@cp949/wasm-media-encoders/worker";
import { loadCodec as loadMp3 } from "@cp949/wasm-media-encoders/mp3";
serveEncoder({ mp3: loadMp3 }); // 코덱 표는 소비자가 고른다.

// 메인 스레드
import { createEncodeClient } from "@cp949/wasm-media-encoders/worker";
const client = createEncodeClient({ createWorker: () => new EncodeWorker() });
const result = await client.encodeAudio({
  codec: "mp3", sampleRate, pcm, signal, onProgress,
  transfer: true, // pcm의 ArrayBuffer를 넘기고 호출자 쪽 버퍼를 분리한다. 기본 false.
});
client.terminate();
```

- 코덱 표를 소비자가 넘기므로 Worker entry가 코덱 WASM을 끌어오지 않는다. 번들 격리가 유지된다. 모든 코덱이 필요하면 루트 entry의 `loaders` 표를 넘긴다.
- Worker는 코덱 핸들을 이름별로 한 번만 로드해 재사용한다. 로드가 실패하면 캐시에서 뺀다.
- 서버는 요청을 도착 순서대로 하나씩 처리한다. 취소한 요청의 세션 해제가 끝난 뒤에 다음 요청이 세션을 만들므로 Worker의 WASM 메모리는 세션 하나분(약 21 MiB)이다. 대기 중에 취소된 요청은 세션을 만들지 않는다. 한 Worker 안에서는 병렬성이 없으므로 처리량은 줄지 않는다.
- `createWorker`는 첫 요청에서 호출한다. Worker 오류나 `messageerror`가 나면 진행 중인 요청을 `worker-failed`로 거부하고 Worker를 버린 뒤 다음 요청에서 다시 만든다.
- 취소하면 클라이언트는 즉시 `aborted`로 거부하고 `abort` 메시지를 보낸다. Worker는 다음 양보 지점(30 ms 이내)에 인코딩을 멈추고 세션을 해제한다. Worker를 죽이는 하드 취소가 필요하면 `terminate()`를 부른다.
- 메시지 프로토콜: 요청 `{ type: "encode", id, codec, options, pcm }`, `{ type: "abort", id }`. 응답 `{ type: "progress", id, frames }`, `{ type: "done", id, bytes, mimeType, mimeTypeWithCodecs, extension }`, `{ type: "error", id, code, message, nativeCode? }`. 결과 `bytes`는 전송한다.
- Worker 객체와 스코프는 `postMessage`·`addEventListener`·`terminate`만 쓰는 최소 인터페이스로 받는다. Node의 `MessagePort`로 단위 테스트를 만들 수 있다.
- `ClientEncodeOptions`는 `codec` 이름의 제네릭이다. 리터럴이면 그 코덱의 옵션만 받고, 선택 목록처럼 `CodecName` 유니온이면 어느 코덱의 옵션이든 받는다(짝은 호출자가 맞춘다).

## 대안과 반려 이유

| 대안 | 반려 이유 |
| --- | --- |
| `createSession`을 동기로 | Chromium 75·84 메인 스레드가 `new WebAssembly.Instance(module)`을 거부한다(실측). Worker나 Node에서만 되는 API는 하나의 계약이 아니다. |
| 로드가 만든 인스턴스를 첫 세션이 재사용 | 인스턴스의 초기 메모리가 338페이지(약 21 MiB)라 세션을 안 만들면 낭비한다. 절약하는 시간은 Chromium 75에서 4 ms다. |
| 최상위 `encodeAudio({ codec, ... })` 유지 | 호출마다 로드하는 문제가 남는다. 전역 캐시는 사용자가 수명을 통제하지 못한다. 핸들 메서드가 같은 일을 두 줄로 한다. |
| 세션 옵션에 `wasm`·`codec` 유지 | 로드와 세션이 분리되면 두 필드의 소유자가 로드다. 세션 옵션에 남기면 `createSession`마다 다른 WASM을 넘길 수 있는 것처럼 보인다. |
| `encodeAudio`가 `Uint8Array`만 반환 | 결과와 형식을 따로 들고 다녀야 한다. Worker 응답과 데모가 MIME 표를 다시 만든다. |
| 라이브러리가 Worker를 생성 | `new Worker(new URL(...), { type: "module" })`는 Chrome 75에서 동작하지 않고, classic Worker는 번들러가 만든다. 소비자가 생성해 넘기는 모양이 번들러에 의존하지 않는다. |
| Worker 클라이언트가 요청마다 Worker를 새로 시작 | 로드한 모듈을 버린다. 취소는 협력 취소로 충분하다. |
| `mime_type()` export 유지 | MIME이 틀린 WASM은 `codec_id`와 스키마가 먼저 거른다. JS 쪽 사실을 C가 또 들고 있게 된다. |
| 오류를 `Error` 하위 클래스 여러 개로 | 분기는 `code` 하나로 충분하다. Worker 경계에서 클래스를 복원하는 비용이 는다. |

## 이후 기능을 막지 않는지 확인

| 이후 기능 | 확인 |
| --- | --- |
| 태그(ID3v2, Vorbis comment) | 세션 옵션에 `tags?`를 더하면 된다. MP3 태그 프레임 패치는 절대 offset이라 ID3v2 길이만큼 밀려도 계약이 같다(03 문서). |
| `Int16Array`·인터리브 입력 | `encode(pcm)`의 인자 타입을 합집합으로 넓히면 된다. 호출자는 깨지지 않는다. |
| 컨테이너 선택 | Opus는 `container: "webm"`으로 오디오 전용 WebM을 출력한다. `codecs` 표와 핸들은 기본 Ogg 형식을 갖고 세션과 `encodeAudio` 결과의 `AudioFormat`은 실제 출력 형식을 담는다. `opus-webm.ts`는 WASM이 출력한 Ogg 페이지에서 패킷을 꺼내고 마지막 granule을 WebM `DiscardPadding`과 재생 길이 계산에 쓴다. |
| 새 코덱 | `codecs.json` 항목과 C 래퍼, 옵션 파일을 더한다. 나머지는 생성한다. |

## 구현 순서

커밋 단위는 다음과 같다. 마지막에 `pnpm verify`와 브라우저·디코더 검사를 실행한다.

1. 이 문서와 `DESIGN.md` 색인.
2. 단일 원본과 ABI 4: `codecs.json`, 생성기, C 헤더, `params_size`·`params_schema`, `patchable` 플래그, C 반영, Makefile, WASM 재빌드, TS 직렬화·로드 검사.
3. 새 공개 API: `loadCodec`, 세션 `encode`·`finish`, `EncoderError`, 메타데이터, `loadWasm` 수정, 협력형 `encodeAudio`와 `signal`, 테스트 이전.
4. Worker 헬퍼와 테스트.
5. 데모, `scripts/`, README, CHANGELOG, 문서 01·03·테스트 지침 갱신.

## 검증 계획

| 대상 | 방법 |
| --- | --- |
| 1 크기·스키마 | 손으로 만든 최소 WASM(`params_size`·`params_schema`만 다른 값)을 `wasm`으로 넘겨 `loadCodec`이 `wasm-incompatible`로 거부하는지 Vitest. 실제 WASM 4개가 생성된 크기·해시와 일치해 로드되는지. 생성기 `--check`. |
| 2 patchable | MP3: `patchable: false` 출력의 첫 프레임이 Xing/Info가 아니고 `patches`가 비었으며 길이가 기본 출력에서 태그 프레임을 뺀 값과 같은지. FLAC: `patchable: false`의 STREAMINFO의 `total_samples`·MD5가 0이고 패치가 없는지. `ffmpeg`로 디코딩 성공. |
| 3 로드 | 모의 fetch로 404, 200이지만 HTML, `application/octet-stream`으로 제공한 정상 WASM(대체 경로로 성공), 네트워크 오류. |
| 4 재사용 | `loadCodec` 1회 뒤 `createSession`이 fetch를 다시 하지 않는지(fetch 호출 수). 세션 10개를 순차 생성하는 시간을 로드+세션과 비교. |
| 5 메타데이터 | `codecs` 표와 `session`·`encodeAudio` 결과의 형식 필드. `scripts/check-package.mjs`가 tarball에서 `@cp949/wasm-media-encoders/codecs`를 import. |
| 6 Worker·취소 | Node `MessagePort`로 클라이언트·서버 단위 테스트(진행률, 취소, 오류 복원, Worker 실패 뒤 재생성). Chromium 75·84에서 실제 Worker. |
| 정리 경로 | `finish()`가 던진 뒤에도 `encodeAudio`와 Worker 서버가 세션을 해제하는지(`dispose` 호출 수). 취소 뒤 같은 Worker의 다음 요청 전에 이전 세션 해제가 끝났는지. |
| 7 오류 | 기존 정규식 단언을 `code` 단언으로 교체. 문자열 비교 테스트를 남기지 않는다. |
| 8 단일 원본 | 생성기 `--check`를 `pnpm verify`에 넣는다. 코덱 목록 불일치 검사(`check-package.mjs`)는 단일 원본으로 대체된 부분을 걷어낸다. |
| 번들 격리 | `scripts/check-package.mjs`의 코덱별 entry 격리 검사를 새 entry에 적용. `/worker`와 `/codecs`가 WASM 파일명을 포함하지 않는지 추가. |
| 회귀 | Vorbis·Opus·FLAC·MP3의 기본 출력 바이트는 스냅샷으로 고정한다. 파라미터에 `flags=0`(`patchable: true`)이 들어가도 출력은 변하지 않아야 한다. |
| 전체 | `pnpm verify`, `pnpm test:browser:legacy 75`, `84`, `pnpm test:decoder`. |

## 측정

Chromium 메인 스레드에서 `mp3.wasm`(127,530바이트)으로 쟀다. 값은 반복 평균이다.

| 항목 | Chromium 75.0.3738.0 | Chromium 84.0.4147.0 |
| --- | ---: | ---: |
| `new WebAssembly.Module(bytes)` 메인 스레드 | `RangeError`(4 KB 초과 거부) | 같음 |
| `new WebAssembly.Instance(module)` 메인 스레드 | `RangeError`(4 KB 초과 거부) | 같음 |
| `WebAssembly.compile(bytes)` | 12.2 ms | 0.5 ms |
| `WebAssembly.instantiate(module, imports)` | 4.2 ms | 0.4 ms |
| 인스턴스 초기 메모리 | 338페이지(약 21 MiB) | 같음 |

Node.js 24.20.0에서 네 코덱의 `compile`은 0.25~0.58 ms, `instantiate`와 `_initialize`는 0.04~0.25 ms다. 반복 호출이라 V8의 코드 캐시가 섞였을 수 있다. 02 문서가 보고한 1초 입력 처리량 52.6~66.2% 감소에서 이 시작 비용이 차지하는 몫은 분리해서 측정하지 않았다.

구현 뒤 Node.js 24.20.0에서 `mp3.wasm`으로 1초 모노 입력을 40회 인코딩하는 반복을 5번 해 중앙값을 냈다.

| 방식 | 1회 평균 |
| --- | ---: |
| 매번 `loadCodec`(바이트 입력)+`encodeAudio` | 4.69 ms |
| `loadCodec` 1회, `encodeAudio` 반복 | 4.06 ms |

핸들을 재사용하면 1회당 0.63 ms(13%)를 아낀다. 이 값은 Node의 컴파일 비용(0.25~0.58 ms)을 반영한다. Chromium 75는 컴파일이 12.2 ms라 절감 폭이 더 클 것으로 추정하지만, 브라우저에서 반복 처리량은 측정하지 않았다.

양보 비용은 같은 환경에서 60초 입력을 5번 인코딩한 중앙값으로 쟀다. `signal` 없음 141 ms, `signal` 있음 143 ms(+1.4%)다. 양보 간격이 30 ms라 60초 입력에서 양보는 수 번이다. 브라우저에서 `MessageChannel` 양보의 메시지 지연은 측정하지 않았다.

## 범위 밖

새 코덱, muxer, 빌드 최적화 플래그(`-O3`, SIMD), 코덱별 스택 크기, CI 구성 변경, 패키지 이름·게시, 버전 번호. 태그, `Int16Array`·인터리브 입력, 컨테이너 분리는 위 표에서 확장 가능성만 확인한다.
