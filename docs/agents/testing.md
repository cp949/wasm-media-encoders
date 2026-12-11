# 테스트 작성과 유지

패키지, 데모, 패키징 스크립트의 테스트에 적용한다. 실행 시점은 [공통 워크플로](workflow-shared.md#검증-게이트)를 따른다.

## 테스트 구성

| 위치 | 검증 대상 |
| --- | --- |
| `packages/wasm-media-encoders/src/__tests__/` | Vitest와 실제 WASM으로 입력 형식, 인코더 옵션, 모노·대용량 인코딩, 세션 상태를 확인. `wasm-session.test.ts`는 fake WASM export로 할당 실패와 오류 반환 경로를, `module.test.ts`는 `loadModule`의 404·MIME 대체 경로와 손으로 만든 WASM의 ABI·`params_size`·`params_schema` 불일치 거부를 확인 |
| `scripts/check-package.mjs` | tarball의 파일·경로, 기본·코덱별 ESM 소비, 선언, WASM 경로와 MIME 계약, 설치한 tarball에서 README 예제 실행 |
| `scripts/check-browser-floor.mjs` | 최종 ESM·데모 JS와 데모 CSS, WASM import/export의 정적 검사 |
| `scripts/test-browser-floor.mjs` | Chromium에서 기본·코덱별 ESM 인코딩, WebM Opus의 짧은 입력 디코딩 길이·재생 길이·클러스터 사이 탐색·재생, 데모 파일 변환·디코딩·다운로드(WebM Opus와 WAV 포함), Worker 진행률·취소·재시도, 오류 표시, 코덱 옵션 영역 전환과 옵션을 바꾼 변환, 기본 옵션 출력의 라이브러리 기본값 일치, 숫자 칸 `:invalid`와 라이브러리 허용 값의 일치, 결과 수치, 첫 요청 실패 뒤 WASM 로드 안내, 샘플레이트 선택, 범위 밖 옵션의 한국어 오류 |
| `scripts/lib/third-party.mjs` | `*.wasm`에 들어가는 제3자 코드와 서브모듈의 라이선스 원문 경로. `scripts/check-package.mjs`가 `THIRD-PARTY-LICENSES`가 그 원문을 그대로 담고 코덱 목록의 모든 WASM이 어느 항목에 속하는지 검사한다 |
| `scripts/lib/codecs.mjs` | 검증 스크립트가 공유하는 코덱 목록. `codecs.json`을 읽고 기본값이 아닌 샘플레이트만 더한다. 생성물과 원본의 일치는 `pnpm check:generated`가 검사한다 |
| `scripts/lib/chromium.mjs` | 브라우저 검증과 `scripts/benchmark-encoder.mjs`가 함께 쓰는 Chromium 실행·정적 서버·CDP 연결. 별도 테스트 없이 두 호출자 실행으로 검증 |

## 작성 판단

- 새 테스트는 보호할 외부 계약과 그 테스트가 잡는 결함을 먼저 정한다. 같은 결함을 기존 테스트가 잡으면 기존 테스트를 사용한다.
- 버그 수정은 재현 테스트의 실패를 먼저 확인한다. WASM ABI나 인코더 옵션을 바꾸면 ABI 버전, `params_size`·`params_schema`, 채널 수·샘플레이트, `EncoderError.code`, 출력과 메모리 증가 경로 중 영향받는 계약을 고정한다. 오류는 메시지 정규식 대신 `code`로 단언한다.
- 패키지 경로와 타입 변경은 tarball 소비 검사에서 검증한다. 소스 import만 확인하면 실제 배포 경로의 누락을 놓칠 수 있다.
- Web Audio와 다운로드는 실제 Chromium에서 확인한다. 테스트용 HTTP 응답이나 CDP 입력은 재현을 위한 경계에만 사용한다.
- 바이너리 기대값이 바뀌면 변경 원인을 설명하고 교체 전에 독립 디코더로 코덱·채널·샘플레이트·길이와 디코딩 성공 여부를 확인한다.
- 기존 테스트를 지우거나 단언을 완화하는 경우 보호하던 계약, 대체 검증과 이유를 기록한다. 테스트 개수와 커버리지 수치만으로 완료를 판정하지 않는다.

## 관련 테스트 실행

네이티브 WASM과 JS 산출물이 변경된 소스에서 빌드됐는지 확인한 뒤 대상 파일을 실행한다.

```sh
pnpm --filter @cp949/wasm-media-encoders build
pnpm --filter @cp949/wasm-media-encoders exec vitest run src/__tests__/module.test.ts
```

`pnpm test`는 Turbo의 빌드 의존성을 따라 패키지 테스트를 실행한다. 검증 기록에는 실행한 파일이나 산출물, 실패 및 skip 건수를 적는다. 브라우저 실행 결과에는 실제 브라우저 버전을 함께 적는다.

## 외부 디코더 검사

패키지 빌드 후 `pnpm test:decoder`를 실행한다. `pnpm verify`와 CI의 `Verify`가 이 검사를 포함한다.
개발 이미지(`.devcontainer/Dockerfile`)가 FFmpeg 7.0.2 정적 빌드를 버전과 SHA-256으로 고정해 `/usr/local/bin`에 둔다. 허용 오차는 이 버전 기준이다. 호스트의 FFmpeg를 쓰려면 7.0.2를 PATH에 둔다.
스크립트는 시작할 때 `ffmpeg`와 `ffprobe`의 존재와 버전을 확인한다. 없거나 7.0.2가 아니면 건너뛰지 않고 오류로 종료한다. 건너뛴 검사가 통과로 읽히는 것을 막기 위해서다. FFmpeg 버전을 바꿀 때는 Dockerfile의 버전·체크섬과 `scripts/test-decoder.mjs`의 `ffmpegVersion`, 허용 오차를 함께 확인한다.
MP3·Vorbis·Opus·FLAC의 모노·스테레오 출력에서 코덱, 샘플레이트(`scripts/lib/codecs.mjs`의 `sampleRate`: MP3·Vorbis 44.1 kHz, Opus 48 kHz), 채널 수와 실제 PCM 디코딩 길이를 검사한다.
FLAC은 `ffprobe`의 길이가 입력 프레임 수와 같고, STREAMINFO의 MD5가 디코딩한 PCM의 MD5와 같은지도 확인한다. 검사는 임시 파일로 읽는다. FFmpeg가 파이프 입력에서는 길이를 내지 않고 MP3의 끝 패딩도 자르지 못하기 때문이다. 컨테이너 길이는 입력과 0.05초 이내여야 한다. 2초 입력에서 MP3는 LAME 태그로 디코더가 지연·패딩을 잘라 입력과 같은 프레임 수여야 하고, Vorbis는 시작 겹침으로 최대 128프레임의 손실을 허용한다. Opus는 pre-skip을 디코더가 버리므로 입력과 같은 프레임 수여야 한다. FLAC은 무손실이라 16·24비트 모두 디코딩 결과가 양자화한 입력과 비트 단위로 같아야 하며, 범위 밖 값·NaN·±Infinity 입력도 포함한다.
Opus는 22.05/44.1/96 kHz 입력(모노·스테레오)을 별도로 검사한다. ffprobe가 48 kHz로 읽어야 하고, 디코딩 길이가 `round(프레임 × 48000 / 입력 샘플레이트)`와 같아야 하며, 시간 이동 없이 비교한 SNR이 35 dB를 넘어야 한다.
각 형식에서 절반으로 자른 출력, 빈 출력과 디코딩할 수 없는 바이트도 검출한다.
WAV는 모노·스테레오에서 범위 밖 값·NaN·±Infinity·반올림 경계 입력의 디코딩 값이 16비트 양자화 기대값과 같아야 한다.
WebM Opus는 48/44.1/16 kHz 입력과 `patchable: false`에서 디코딩 길이가 `round(프레임 × 48000 / 입력 샘플레이트)`이고 디코딩 샘플이 같은 입력의 Ogg Opus와 같아야 한다. 48 kHz 1프레임 입력은 FFmpeg가 Ogg를 WebM으로 재포장한 결과와 디코딩 샘플이 같아야 하며, FFmpeg 7.0.2가 지연 312프레임을 남기는 동작을 기대값으로 고정한다.
