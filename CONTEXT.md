# wasm-media-encoders 용어

| 용어 | 뜻 |
| --- | --- |
| PCM | 인코더에 넘기는 비압축 오디오 샘플. 채널별 `Float32Array`로 표현한다. |
| 코덱 핸들 | `loadCodec(name, options)`가 반환하는 `LoadedCodec`. 컴파일하고 ABI·코덱·파라미터 배치 검사를 마친 모듈과 코덱 메타데이터를 가지며 `createSession()`과 `encodeAudio()`를 제공한다. 네이티브 자원은 없다. |
| 인코딩 세션 | `handle.createSession(options)`가 만들고 `encode()`, `finish()`, `dispose()`를 제공하는 MP3, Ogg Vorbis, Ogg Opus, WebM Opus 또는 FLAC 인코더. 세션마다 WASM 인스턴스를 새로 만든다. `finish()`는 `{ tail, patches }`를 반환한다. |
| 단발 변환 | `handle.encodeAudio(options)`가 전체 PCM을 받아 패치를 적용한 `{ bytes, mimeType, mimeTypeWithCodecs, extension }`을 반환하는 방식. 청크 분할, 진행률 알림(`onProgress`), 취소(`signal`), 세션 해제를 맡는다. |
| `patchable` | 공통 옵션(기본 `true`). `false`면 MP3 Xing/Info 태그, FLAC MD5·STREAMINFO 갱신, WebM Opus 재생 길이·탐색 인덱스를 생략해 패치가 없다. 이미 보낸 바이트를 고칠 수 없는 소비자용이다. C 쪽 플래그는 `noPatches`다. |
| `EncoderError` | 이 패키지가 던지는 모든 오류. `code`로 분기하고 `recoverable`은 같은 세션을 계속 쓸 수 있는지를 나타낸다. |
| WASM ABI | JS와 WASM 바이너리 사이의 함수·메모리·파라미터 배치·버전 계약. 버전 4부터 `params_size()`와 `params_schema()`로 파라미터 배치까지 로드 시점에 검사한다. |
| 단일 원본 | `packages/wasm-media-encoders/codecs.json`. 코덱 사실(파라미터 필드, enum, MIME, 확장자)의 원본이고 `scripts/generate-codecs.mjs`가 C 헤더, JS 배치, 코덱 정의, entry, `package.json`의 `exports`를 생성한다. |
| WASM 세션 | WASM 인스턴스 하나와 인코더 핸들 하나를 소유하는 패키지 내부 모듈(`src/wasm/session.ts`의 `openSession`). PCM 복사, 출력 소유권과 세션 상태를 맡고 `checkCompatibility`가 로드 시점의 호환성을 판정한다. |
| 코덱 옵션 | 코덱별 공개 옵션을 검증하고 기본값을 채워 C 파라미터 구조체 바이트로 바꾸는 패키지 내부 모듈(`src/codecs/mp3-options.ts`, `src/codecs/vorbis-options.ts` 등). |
| 코덱 정의 | 코덱 옵션에 메타데이터와 기본 WASM 로더를 더해 코덱 하나의 사실을 모은 생성 모듈(`src/codecs/mp3.ts` 등). 코덱별 entry는 자기 코덱의 정의만 import한다. |
| Worker 서버·클라이언트 | `@cp949/wasm-media-encoders/worker`의 `serveEncoder()`(Worker 쪽)와 `createEncodeClient()`(메인 쪽). 코덱 표는 소비자가 넘기고 Worker 생성도 소비자가 한다. |
| 외부 WASM | 패키지의 공개 WASM 경로 또는 호출자가 공급하는 WASM 입력. |
| 데모 | `apps/demo`에서 공개 패키지 API로 로컬 오디오를 변환하고 재생·다운로드하는 앱. |
