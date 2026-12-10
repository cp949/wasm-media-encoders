# @cp949/wasm-media-encoders

브라우저와 Node.js에서 PCM 오디오를 MP3, Ogg Vorbis, Ogg Opus, FLAC 파일로 인코딩한다. 인코더는 LAME, libvorbis, libopus, libFLAC을 WebAssembly로 빌드한 것이다.

- 입력: 채널별 `Float32Array`. 샘플 값은 `-1.0`부터 `1.0`까지다.
- 출력: 파일로 저장하거나 `Blob`으로 만들 수 있는 `Uint8Array`.
- 채널: 모노와 스테레오.
- 실행 환경: 브라우저 ESM은 Chrome 75 이상을 타깃으로 빌드한다. Node.js는 22.18 이상을 지원한다. CommonJS 빌드는 없다.

## 설치

```sh
npm install @cp949/wasm-media-encoders
```

## 빠른 시작

다음 예제는 Node.js에서 1초 길이의 440 Hz 사인파를 MP3 파일로 만든다.

```js
import { writeFile } from "node:fs/promises";
import { loadCodec } from "@cp949/wasm-media-encoders";

const sampleRate = 44100;
const pcm = Float32Array.from({ length: sampleRate }, (_, frame) =>
  0.25 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate),
);
const mp3 = await loadCodec("mp3");
const { bytes } = await mp3.encodeAudio({
  sampleRate,
  pcm: [pcm],
  rateControl: { mode: "cbr", kbps: 128 },
});
await writeFile("tone.mp3", bytes);
```

코덱 이름은 `"mp3"`, `"vorbis"`, `"opus"`, `"flac"`이다. 코덱마다 받는 옵션은 [옵션](#옵션)에 있다.

## 용어

| 용어 | 뜻 |
| --- | --- |
| PCM | 압축하지 않은 오디오 샘플. 이 패키지는 채널마다 `Float32Array` 하나를 받는다. |
| 프레임 | 같은 시각의 샘플을 채널마다 하나씩 묶은 단위. 44,100 Hz 오디오 1초는 44,100프레임이다. |
| 핸들 | `loadCodec()`이 반환하는 값. 컴파일한 WASM 모듈을 가지며 여러 번 재사용한다. |
| 세션 | 인코딩 한 건의 상태. `createSession()`으로 만들고 끝나면 `dispose()`로 해제한다. |
| 패치 | 인코딩이 끝난 뒤에야 알 수 있는 값(전체 길이 등)을 이미 받은 출력의 앞쪽에 덮어쓰는 바이트. |

## 사용 방법 고르기

| 상황 | 방법 | import |
| --- | --- | --- |
| PCM 전체를 이미 가지고 있다 | [단발 인코딩](#단발-인코딩): `encodeAudio()` | `@cp949/wasm-media-encoders` |
| PCM이 조금씩 들어온다(녹음, 스트림) | [청크 인코딩](#청크-인코딩): `createSession()` | `@cp949/wasm-media-encoders` |
| 브라우저에서 UI를 멈추지 않아야 한다 | [Worker에서 인코딩](#worker에서-인코딩) | `@cp949/wasm-media-encoders/worker` |
| 코덱 하나만 번들에 넣는다 | 코덱별 entry | `@cp949/wasm-media-encoders/mp3` 등 |
| MIME과 확장자만 필요하다 | [코덱 메타데이터](#코덱-메타데이터) | `@cp949/wasm-media-encoders/codecs` |

코덱별 entry(`/mp3`, `/vorbis`, `/opus`, `/flac`)의 `loadCodec()`은 코덱 이름을 받지 않는다. 그 entry만 import하면 다른 코덱의 WASM은 번들에 들어가지 않는다.

## 단발 인코딩

`loadCodec(name)`은 핸들을 반환한다. 이때 WASM을 가져와 컴파일하고, ABI·코덱·파라미터 배치가 JS와 맞는지 검사한다.

핸들의 `encodeAudio(options)`는 다음 순서로 동작한다.

1. 모든 채널의 길이가 같은지 확인한다.
2. PCM을 최대 16,384프레임씩 나눠 인코딩한다.
3. 세션을 해제한다. 실패한 경우에도 해제한다.
4. 패치를 적용한 `{ bytes, mimeType, mimeTypeWithCodecs, extension }`을 반환한다.

예제는 [빠른 시작](#빠른-시작)에 있다.

핸들은 한 번만 만들어 재사용한다. 호출마다 `loadCodec()`을 부르면 WASM을 매번 가져와 컴파일한다. Chromium 75에서 `mp3.wasm`(약 125 KiB)의 컴파일은 약 12 ms, 인스턴스 생성은 약 4 ms였다. Chromium 84에서는 약 0.5 ms와 0.4 ms였다.

### 메인 스레드와 취소

`signal` 없이 브라우저의 메인 스레드에서 `encodeAudio()`를 부르면 인코딩이 끝날 때까지 스레드를 점유해 UI가 멈춘다. 메인 스레드에서는 `signal`을 주거나 [Worker](#worker에서-인코딩)를 쓴다.

- `signal`(`AbortSignal`)을 주면 약 30 ms마다 이벤트 루프에 양보해 취소를 관찰한다.
- 취소하면 세션을 해제하고 `code: "aborted"`인 `EncoderError`로 거부한다. 이 오류의 `name`은 `"AbortError"`다.
- `signal.reason`은 `EncoderError.cause`에 담긴다. `reason`을 지원하는 브라우저에서만 해당한다.

## 청크 인코딩

PCM을 여러 번에 나눠 넣을 때는 세션을 직접 다룬다. 순서는 다음과 같다.

1. `handle.createSession(options)`로 세션을 만든다.
2. `encode(pcm)`을 반복해서 부르고 반환된 바이트를 모은다.
3. `finish()`를 한 번 불러 남은 출력(`tail`)과 패치(`patches`)를 받는다.
4. `finally`에서 `dispose()`를 부른다.
5. `applyPatches()`로 모은 출력에 패치를 적용한다.

```js
import { applyPatches, loadCodec } from "@cp949/wasm-media-encoders/vorbis";

const sampleRate = 44100;
const vorbis = await loadCodec();
const session = await vorbis.createSession({ channels: 1, sampleRate, vbrQuality: 3 });
const chunks = [];
let patches;
try {
  for (let offset = 0; offset < sampleRate; offset += 4096) {
    const channel = Float32Array.from({ length: Math.min(4096, sampleRate - offset) }, (_, frame) =>
      0.25 * Math.sin((2 * Math.PI * 440 * (offset + frame)) / sampleRate),
    );
    chunks.push(session.encode([channel]));
  }
  const finished = session.finish();
  chunks.push(finished.tail);
  patches = finished.patches;
} finally {
  session.dispose();
}
// 패치는 finish() 뒤에 이미 받은 출력의 앞쪽을 덮어쓴다. 패치가 없는 코덱은 빈 배열이라 코덱을 바꿔도 같은 코드가 동작한다.
// 청크를 이어 붙이지 않고 목록째로 넘기면 각 청크를 제자리에서 고친다.
applyPatches(chunks, patches);
const ogg = new Blob(chunks, { type: session.mimeType });
if (ogg.size === 0) throw new Error("인코딩된 Ogg 데이터가 없습니다.");
```

`encode()`의 규칙은 다음과 같다.

- 인자는 채널 순서대로 놓은 `Float32Array` 배열이다. 모든 채널의 길이가 같아야 한다.
- 한 번에 넘기는 길이에는 제한이 없다. 세션이 16,384프레임 단위로 나눠 인코딩하므로 WASM 메모리는 입력 길이만큼 늘지 않는다.
- 코덱이 입력을 모으는 중이면 빈 `Uint8Array`를 반환한다.
- 반환값은 이후 호출이나 세션 해제 뒤에도 보관할 수 있다. `finish()`의 반환값도 같다.

`finish()`는 한 번만 호출할 수 있다. `dispose()`는 여러 번 호출해도 된다.

### 실패 뒤에는 `dispose()`

세션이 `EncoderError`를 던진 뒤에는 `dispose()`하는 것이 안전하다. `encodeAudio()`는 성공과 실패 모두에서 세션을 해제한다.

같은 세션을 계속 쓸 수 있는 오류는 `recoverable`이 `true`인 `invalid-pcm` 하나다. 채널 수나 길이가 맞지 않는 PCM은 WASM 메모리를 건드리기 전에 거부하므로, 올바른 PCM으로 다시 `encode()`할 수 있다. 그 밖의 오류 뒤에는 `dispose()`만 할 수 있다.

### 패치

MP3와 FLAC은 파일 앞쪽에 전체 길이 같은 값을 적는다. 이 값은 인코딩이 끝나야 정해지는데, 앞쪽 바이트는 이미 `encode()`가 반환한 뒤다. 그래서 `finish()`가 "이 위치를 이 바이트로 덮어쓰라"는 목록을 `patches`로 돌려준다.

- 패치 하나는 `{ offset, bytes }`다. `encode()`와 `finish().tail`의 반환값을 순서대로 이은 출력에서 `offset`부터 `bytes.length` 바이트를 덮어쓴다. 출력 길이는 바뀌지 않는다.
- MP3는 첫 프레임의 Xing/Info 태그를, FLAC은 STREAMINFO를 패치한다. Vorbis와 Opus는 패치가 없어 `patches`가 빈 배열이다.
- `applyPatches(output, patches)`가 목록을 순서대로 적용한다. 범위를 벗어난 패치가 하나라도 있으면 아무것도 쓰지 않고 `code: "invalid-patch"`인 `EncoderError`를 던진다.
- `output`은 이어 붙인 `Uint8Array` 하나이거나, `encode()`와 `finish().tail`이 반환한 순서 그대로의 청크 목록(`Uint8Array[]`)이다. 청크 목록이면 패치가 청크 경계에 걸쳐도 각 청크를 제자리에서 고친다. 범위는 청크 길이의 합이다.

**패치를 청크에 직접 나눠 적용하지 말고 청크 목록을 `applyPatches()`에 넘긴다.** 첫 `encode()`가 빈 청크를 반환하면 MP3 태그 패치(offset 0)는 첫 청크가 아닌 뒤쪽 청크에 있다.

패치를 적용하지 않아도 출력은 유효한 파일이다. 다만 다음이 빠진다.

- MP3: 길이 정보가 없다. 맨 앞의 빈 프레임 때문에 시작이 1,152프레임(44.1 kHz에서 26 ms) 늦다.
- FLAC: 총 샘플 수와 MD5가 0(알 수 없음)이다.

### `patchable` 옵션

이미 내보낸 바이트를 고칠 수 없는 소비자(네트워크 스트리밍 등)는 `patchable: false`로 둔다. 출력을 모아 저장하거나 파일에 쓰면서 앞쪽을 고칠 수 있으면 기본값(`true`)을 쓴다. 이 옵션은 청크로 인코딩하는지와 무관하다.

| | `patchable: true`(기본) | `patchable: false` |
| --- | --- | --- |
| MP3 | 맨 앞에 Xing/Info 태그 프레임을 두고 패치로 길이 정보를 채운다. | 태그 프레임이 없다. 첫 프레임부터 오디오이고 패치가 없다. |
| FLAC | STREAMINFO의 총 샘플 수와 MD5를 패치로 채운다. | MD5를 계산하지 않아 처리량이 약 8~11% 높다. 총 샘플 수와 MD5는 0(알 수 없음)이다. |
| Vorbis, Opus | 영향 없음 | 영향 없음 |

### 핸들 수명과 메모리

- 핸들은 컴파일한 모듈과 메타데이터만 가진다. 네이티브 자원이 없어 해제할 것이 없다.
- `createSession()`은 세션마다 새 WASM 인스턴스를 만든다. 세션은 동시에 써도 서로 영향을 주지 않는다.
- 인스턴스 하나의 초기 메모리는 약 21 MiB(338페이지)다. 세션 여러 개를 동시에 쓰면 메모리가 세션 수에 비례해 늘어난다.
- 세션은 인스턴스를 직접 참조한다. 세션이 살아 있는 동안 핸들을 놓아도 된다.
- `createSession()`이 비동기인 이유는 Chromium 75·84의 메인 스레드가 4 KB를 넘는 모듈의 동기 인스턴스 생성을 거부하기 때문이다.

## Worker에서 인코딩

`@cp949/wasm-media-encoders/worker`는 두 함수를 제공한다.

- `serveEncoder(loaders)`: Worker 파일에서 부른다. 인코딩 요청을 받아 처리한다.
- `createEncodeClient({ createWorker })`: 메인 스레드에서 부른다. Worker에 요청을 보내고 결과를 받는다.

Worker 객체는 라이브러리가 만들지 않는다. Chrome 75는 module Worker를 지원하지 않으므로(Chrome 80부터), 소비 앱의 번들러가 만든 Worker 생성자를 `createWorker`로 넘긴다. 코덱 표(`loaders`)도 Worker 파일이 넘기므로 쓰는 코덱의 WASM만 번들에 들어간다.

```ts
// encode.worker.ts. mp3만 쓰면 mp3.wasm만 번들에 들어간다.
import { loadCodec } from "@cp949/wasm-media-encoders/mp3";
import { serveEncoder } from "@cp949/wasm-media-encoders/worker";

serveEncoder({ mp3: loadCodec });
```

```ts
// main.ts. Vite의 `?worker`는 번들러가 Worker 생성자를 만든다.
import { createEncodeClient } from "@cp949/wasm-media-encoders/worker";
import EncodeWorker from "./encode.worker?worker";

const client = createEncodeClient({ createWorker: () => new EncodeWorker() });
const controller = new AbortController();
const { bytes, mimeType } = await client.encodeAudio({
  codec: "mp3",
  sampleRate: 44100,
  pcm: [channel],
  signal: controller.signal,
  onProgress: (frames) => console.log(frames),
  transfer: true, // pcm의 ArrayBuffer를 Worker로 넘긴다(호출자 쪽 버퍼는 분리된다). 기본값은 복사.
});
```

동작 규칙은 다음과 같다.

- 처리 순서: 서버는 코덱 핸들을 이름별로 한 번만 로드하고, 요청을 도착 순서대로 하나씩 처리한다. 취소한 요청의 세션 해제가 끝난 뒤에 다음 요청이 시작하므로 Worker의 WASM 메모리는 세션 하나분으로 묶인다.
- 취소: 클라이언트는 즉시 `aborted`로 거부하고 Worker에 `abort`를 보낸다. Worker를 종료하는 것은 `client.terminate()`다.
- Worker 오류: `error`나 `messageerror`가 나면 진행 중인 모든 요청을 `worker-failed`로 거부하고 Worker를 버린다. 다음 요청에서 `createWorker`를 다시 부른다.
- 오류 전달: 서버가 보낸 `EncoderError`는 `code`, `message`, `nativeCode`를 복원한다. `cause`는 복원하지 않는다.

## 코덱 메타데이터

`codecs`는 코덱 이름별 `{ name, mimeType, mimeTypeWithCodecs, extension }`이다. 핸들, 세션, `encodeAudio()` 결과에도 같은 값이 들어 있다.

| 코덱 | `mimeType` | `mimeTypeWithCodecs` | `extension` |
| --- | --- | --- | --- |
| `mp3` | `audio/mpeg` | `audio/mpeg` | `mp3` |
| `vorbis` | `audio/ogg` | `audio/ogg; codecs="vorbis"` | `ogg` |
| `opus` | `audio/ogg` | `audio/ogg; codecs="opus"` | `opus` |
| `flac` | `audio/flac` | `audio/flac` | `flac` |

- `Blob`의 `type`과 다운로드 응답에는 `mimeType`을 쓴다.
- `MediaSource.isTypeSupported`와 `canPlayType`에는 `mimeTypeWithCodecs`를 쓴다.
- `@cp949/wasm-media-encoders/codecs` entry는 WASM을 import하지 않는다. Worker를 쓰는 앱의 UI 번들에서 이 entry를 쓰면 WASM이 UI 번들에 들어가지 않는다.

## 옵션

`createSession(options)`와 `encodeAudio(options)`는 공통 옵션과 코덱별 옵션을 함께 받는다. `loadCodec(name, options)`는 `wasm`과 `signal`만 받는다.

### 공통

| 옵션 | 받는 곳 | 값 |
| --- | --- | --- |
| `sampleRate` | `createSession`, `encodeAudio` | PCM의 샘플레이트(Hz). 1~2,147,483,647 범위의 정수다. 실제 인코딩 가능 범위는 코덱에 따른다. Opus는 8000~192000, FLAC은 655,350 이하만 받는다. |
| `channels` | `createSession` | 1 또는 2. `encodeAudio`는 `pcm.length`에서 추론한다. |
| `pcm` | `encodeAudio` | 채널별 `Float32Array` 배열. |
| `patchable` | `createSession`, `encodeAudio` | 기본 `true`. [`patchable` 옵션](#patchable-옵션)을 본다. |
| `signal` | `loadCodec`, `encodeAudio` | `AbortSignal`. 취소하면 `aborted`로 거부한다. `encodeAudio`는 `signal`이 있을 때만 약 30 ms마다 이벤트 루프에 양보한다. |
| `onProgress` | `encodeAudio` | 청크를 쓸 때마다 지금까지 처리한 누적 프레임 수로 호출된다. 마지막 호출 값은 `pcm[0].length`와 같고 `finish()` 뒤에는 호출되지 않는다. 0프레임 입력에서는 호출되지 않는다. 콜백이 던진 예외는 세션을 해제한 뒤 `encodeAudio`의 거부 사유가 된다. |
| `wasm` | `loadCodec` | URL 문자열·`URL`, `ArrayBuffer`, `Uint8Array` 또는 컴파일된 `WebAssembly.Module`. 생략하면 패키지에 포함된 해당 코덱의 WASM을 사용한다. |

### MP3

| 옵션 | 값 |
| --- | --- |
| `rateControl` | CBR은 `{ mode: "cbr", kbps }`. 허용 비트레이트는 8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320 kbit/s이다. VBR은 `{ mode: "vbr", quality }`, 0 이상 10 미만이다. 값이 낮을수록 품질이 높으며 기본값은 4다. |
| `outputSampleRate` | 8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000 Hz. 생략하면 LAME이 고른다. |

### Ogg Vorbis

| 옵션 | 값 |
| --- | --- |
| `vbrQuality` | -1~10. 값이 높을수록 품질이 높으며 기본값은 3이다. |
| `oggSerialNo` | Ogg 스트림 일련번호. -2,147,483,648~2,147,483,647 범위의 정수다. 생략하면 이 범위에서 임의로 선택한다. |

### Ogg Opus

`sampleRate`가 8000, 12000, 16000, 24000, 48000이면 그대로 인코딩한다. 그 밖의 값은 48 kHz로 리샘플링한다. 출력은 항상 48 kHz이고, 디코더가 내는 길이는 `round(프레임 수 × 48000 / sampleRate)`다.

| 옵션 | 값 |
| --- | --- |
| `bitrate` | 목표 비트레이트(bps). 6,000~510,000 범위의 정수이며 기본값은 채널당 48,000이다. |
| `application` | `"audio"`(기본값) 또는 `"voip"`. |
| `complexity` | 0~10 정수. 클수록 느리고 같은 비트레이트에서 품질이 좋다. 기본값은 10이다. |
| `bitrateMode` | `"cvbr"`(기본값, 제한된 가변), `"vbr"`(제한 없는 가변), `"cbr"`(고정). |
| `signalType` | `"auto"`(기본값), `"voice"`, `"music"`. 낮은 비트레이트에서 코딩 모드 선택에 영향을 준다. |
| `oggSerialNo` | Vorbis의 `oggSerialNo`와 같다. |

### FLAC

| 옵션 | 값 |
| --- | --- |
| `bitDepth` | 16(기본값) 또는 24. float 샘플에 2^(비트 깊이-1)을 곱해 가장 가까운 정수로 반올림하고(0.5는 0에서 먼 쪽), 범위를 넘는 값은 자르며 NaN은 0으로 바꾼다. 디더링은 하지 않는다. |
| `compressionLevel` | 0(가장 빠름)~8(가장 작음) 정수. 기본값은 5다. |

## 오류

이 패키지가 던지는 오류는 모두 `EncoderError`다. 호출자는 메시지 대신 `code`로 분기한다. 메시지는 영어 기술 문장이다.

| 속성 | 뜻 |
| --- | --- |
| `code` | 아래 표의 값. |
| `recoverable` | 같은 세션을 계속 쓸 수 있는지. `invalid-pcm`만 `true`다. |
| `nativeCode` | 코덱 내부 반환값. 있는 경우에만 들어 있다. |
| `cause` | 원인 오류. 있는 경우에만 들어 있다. |

| `code` | 의미 |
| --- | --- |
| `invalid-option` | 옵션 값이 범위 밖이거나 형식이 틀렸다. 인스턴스를 만들기 전에 던진다. |
| `invalid-pcm` | 채널 수나 채널 길이가 맞지 않는다. `recoverable: true`. |
| `invalid-state` | `finish()` 뒤 `encode()`, 해제한 세션 사용 등 순서가 틀렸다. |
| `unsupported-codec` | 코덱 이름이 없다. |
| `wasm-load-failed` | 가져오기(HTTP 오류 상태, 네트워크 오류)나 컴파일에 실패했다. |
| `wasm-incompatible` | ABI 버전, 코덱 식별자, 파라미터 구조체 크기·스키마가 JS와 다르다. 로드 시점에 던진다. |
| `encoder-init-failed` | 코덱이 옵션을 거부했다. |
| `encode-failed` | 인코딩 중 코덱이 실패했다. `nativeCode`를 확인한다. |
| `out-of-memory` | WASM 메모리를 할당하지 못했다. |
| `invalid-patch` | 패치 형식이나 범위가 틀렸다. |
| `aborted` | `signal`로 취소했다. `name`은 `"AbortError"`. |
| `worker-failed` | Worker 생성·통신·실행에 실패했다. |

## WASM 배포

엔트리를 import하는 것만으로는 WASM을 로드하지 않는다. `loadCodec()`을 부를 때 가져온다.

번들러가 `new URL(..., import.meta.url)` 자산을 처리하면 별도 WASM 파일이 앱에 포함된다. 이 경우 따로 설정할 것이 없다.

URL에서 가져올 때의 동작은 다음과 같다.

- `response.ok`를 확인한다. 404와 HTML 응답은 상태 코드와 `Content-Type`을 담은 `wasm-load-failed`가 된다.
- `Content-Type`이 `application/wasm`이면 스트리밍 컴파일을 쓴다.
- 다른 MIME이면 바이트로 읽어 컴파일한다. 서버 설정이 틀려도 바이트가 정상이면 로드된다.

브라우저에서 모듈을 직접 호스팅할 때는 패키지의 `dist/es/`와 `wasm/` 상대 경로를 유지한다.

빌드에서 WASM 위치를 직접 관리할 때는 다음 경로를 쓰고 `loadCodec()`의 `wasm` 옵션으로 넘긴다.

- `@cp949/wasm-media-encoders/wasm/mp3.wasm`
- `@cp949/wasm-media-encoders/wasm/vorbis.wasm`
- `@cp949/wasm-media-encoders/wasm/opus.wasm`
- `@cp949/wasm-media-encoders/wasm/flac.wasm`

다음 예제는 Node.js에서 공개 경로를 해석해 바이너리를 넘긴다.

```js
import { readFile, writeFile } from "node:fs/promises";
import { loadCodec } from "@cp949/wasm-media-encoders/mp3";

const wasmUrl = new URL(import.meta.resolve("@cp949/wasm-media-encoders/wasm/mp3.wasm"));
const wasm = await readFile(wasmUrl);
const sampleRate = 44100;
const pcm = Float32Array.from({ length: sampleRate }, (_, frame) =>
  0.25 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate),
);
const mp3 = await loadCodec({ wasm });
const { bytes } = await mp3.encodeAudio({ sampleRate, pcm: [pcm] });
await writeFile("custom.mp3", bytes);
```

## WAV로 저장

이 패키지는 WAV 인코더를 제공하지 않는다. WAV 헤더는 전체 크기를 앞에 적는데, 청크로 내보낸 출력은 이미 전달한 뒤라 헤더를 고칠 수 없다. PCM을 모두 가진 단발 변환이면 헤더를 정확히 쓸 수 있다.

다음 예제는 PCM을 16비트 WAV로 저장한다. 변환 규칙은 FLAC의 `bitDepth: 16`과 같다. `2^15`를 곱해 가장 가까운 정수로 반올림하고(0.5는 0에서 먼 쪽), 범위를 넘는 값은 자르며 NaN은 0으로 바꾼다.

```js
import { writeFile } from "node:fs/promises";

function encodeWav(pcm, sampleRate) {
  const channels = pcm.length;
  const frames = pcm[0].length;
  const dataBytes = frames * channels * 2;
  if (dataBytes > 0xffffffff - 36) throw new Error("WAV는 4 GiB를 넘을 수 없다.");

  const wav = new DataView(new ArrayBuffer(44 + dataBytes));
  const text = (offset, value) =>
    [...value].forEach((char, i) => wav.setUint8(offset + i, char.charCodeAt(0)));
  text(0, "RIFF");
  wav.setUint32(4, 36 + dataBytes, true);
  text(8, "WAVEfmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // 정수 PCM
  wav.setUint16(22, channels, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * channels * 2, true);
  wav.setUint16(32, channels * 2, true);
  wav.setUint16(34, 16, true);
  text(36, "data");
  wav.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (const channel of pcm) {
      const sample = channel[frame];
      const scaled = Number.isNaN(sample) ? 0 : Math.min(Math.max(sample * 32768, -32768), 32767);
      wav.setInt16(offset, Math.trunc(scaled >= 0 ? scaled + 0.5 : scaled - 0.5), true);
      offset += 2;
    }
  }
  return new Uint8Array(wav.buffer);
}

const sampleRate = 44100;
const pcm = Float32Array.from({ length: sampleRate }, (_, frame) =>
  0.25 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate),
);
await writeFile("tone.wav", encodeWav([pcm], sampleRate));
```

## License

This project is licensed under the terms of the **MIT** license.

`wasm/*.wasm`에는 제3자 코드가 정적으로 들어 있고 각 라이선스가 따로 적용된다. 라이선스 원문과 소스 위치는 패키지의 `THIRD-PARTY-LICENSES`에 있다.

| WASM | 포함된 코드 | 라이선스 |
| --- | --- | --- |
| `mp3.wasm` | LAME | LGPL |
| `vorbis.wasm` | libogg, libvorbis | Xiph.Org BSD 계열 |
| `opus.wasm` | libopus, libogg, SpeexDSP(리샘플러) | Xiph.Org BSD 계열 |
| `flac.wasm` | libFLAC | Xiph.Org BSD 계열 |
| 모든 WASM | musl libc, Emscripten 런타임 | MIT |

LGPL이 적용되는 코드는 `mp3.wasm`에만 있다. 코덱별 entry(`@cp949/wasm-media-encoders/vorbis` 등)만 가져오면 `mp3.wasm`은 번들에 들어가지 않는다. `wasm` 옵션으로 직접 빌드한 WASM을 넘길 수도 있다.
