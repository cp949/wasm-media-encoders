# wasm-media-encoders 현대화 구현 계획

> 실행 시 `superpowers:executing-plans`를 적용한다. 독립 작업으로 나누어 실행하기로 정하면 `superpowers:subagent-driven-development`를 적용한다.

**목표** · audr의 pnpm/Turborepo 구성을 따라 라이브러리와 `apps/demo`를 운영하고, 브라우저에서 MP3·Ogg Vorbis 인코딩을 검증한다.

**구조** · 먼저 현재 배포 계약과 동작을 기록한다. 같은 코덱 소스로 JS 도구를 바꾼 뒤 WASM 도구와 코덱 라이브러리를 개별 검증한다. 데모와 최소 소비자 페이지는 패키지의 최종 산출물로 실행한다.

**도구** · pnpm, Turborepo, TypeScript 7 우선 및 6 대안, tsdown, Oxlint, Oxfmt, Vitest, Vite, Emscripten/Binaryen, 격리 Chromium.

**요구사항** · 사용자 요청과 [레거시 Chrome 지원 가이드](https://gist.github.com/cp949/0e4e5704412e0540ec63341bd7b7db3d)를 기준으로 한다.

## 전역 조건

- Chrome 75를 첫 목표로 잡는다. 동일한 검증 세트로 Chrome 84 실측을 필수화한다. 75 검증 실패나 실행 환경 미확보 시 사유와 수치를 남기고 84가 전부 통과했을 때만 84를 지원 하한으로 문서화한다. 84 미확인 또는 실패 시 전환 완료 판정을 보류한다.
- 패키지 이름, 공개 API와 인코더 옵션, 인라인 WASM 팩토리, 외부 WASM 입력, UMD 전역, ESM/CJS 및 `./esnext` 사용 형태를 유지한다. Node 빌드 도구의 요구 버전과 소비자 런타임 하한을 별도로 관리한다. 현재 런타임 선언은 `node >= 10`이며 기존 계약이 재현되는지 확인한다. 하한 변경이 필요하면 별도 결정으로 남긴다.
- 라이브러리는 전역 polyfill을 주입하지 않는다. `./esnext` 사용 시 구형 브라우저용 소비자 빌드에서 필요한 변환을 한다. 배포 워크플로 추가, npm 게시, push 및 데모 호스팅은 별도 범위로 둔다.

## 현재 확인한 사실

- 기준 커밋은 `02f7e13`, 패키지는 `wasm-media-encoders@0.7.0`이다. Rollup/SWC, TypeScript 5.4.3, Vitest 1, Yarn PnP를 사용한다. README의 UMD 경로는 `dist/umd/WasmMediaEncoder.min.js`다.
- Emscripten 2.0.8 Dev Container와 `Makefile`이 WASM을 만든다. LAME, libogg, libvorbis 서브모듈 3개는 현재 checkout에서 미초기화다. 기존 MP3·Ogg 바이너리 기대값 파일은 10개다.
- `package.json`의 `./wasm/mp3.wasm`은 `./wasm.mp3.wasm`을 가리킨다. 다른 WASM 경로와 함께 tarball에서 해석하도록 검사하고 이 경로를 `./wasm/mp3.wasm`으로 수정한다.
- audr는 `apps/*`, `packages/*`, TypeScript 7, Oxlint/Oxfmt 및 Turbo 검증을 사용한다. Chrome 75 빌드 목표와 Chrome 83 자동화 실행을 별도로 관리한다. 이 프로젝트는 75 지원을 선언할 때 75 실행 근거도 요구한다.
- tsdown은 버전이 포함된 브라우저 빌드 목표와 ESM/CJS/UMD를 지원한다. 문법 변환과 런타임 API 지원을 별도로 검증한다. [tsdown Target](https://tsdown.dev/options/target), [tsdown Output Format](https://tsdown.dev/options/output-format)

## 파일 배치

| 경로 | 책임 |
| --- | --- |
| 루트 `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `turbo.json`, `tsconfig.base.json`, `.oxlintrc.json`, `.oxfmtrc.json`, `.gitignore` | 공개 패키지와 비공개 데모의 실행 명령, 작업 의존성, 공통 정적 검사 |
| `packages/wasm-media-encoders/{src,Makefile,printVersion.ts,package.json,tsdown.config.ts,tsconfig.json,vitest.config.ts}` | 공개 패키지의 API·WASM 빌드·패키징·테스트. `src/wasm`의 gitlink 3개와 `.gitmodules`를 함께 이동 |
| `apps/demo/{index.html,package.json,vite.config.ts,tsconfig.json,src/main.ts,src/style.css}` | 공개 API를 사용하는 로컬 파일 인코딩 데모 |
| `scripts/{check-package.mjs,check-browser-floor.mjs,test-browser-floor.mjs}`, `docker/browser-floor/Dockerfile` | tarball 소비 검사, 산출물 정적 확인, 실제 브라우저 실행 |
| `.devcontainer/`, 루트 및 패키지 `README.md` | 고정 WASM 도구 환경과 설치·실행·지원 범위 설명 |

## 1. 기준 산출물과 실행 환경 확보

- [ ] 임시 checkout에서 `git submodule update --init --recursive`를 실행한다. `git submodule status`로 3개 SHA를 기록한다. Emscripten 2.0.8 환경에서 `make prod`, `make test`, `yarn pack`을 실행한다. 패키지 파일 목록, JS/WASM 크기와 해시, WASM import/export, 테스트 개수와 실패 수를 기록한다. 기준 빌드가 막히면 실패 명령과 원인을 남기고 0.7.0 공개 tarball을 비교 대상으로 확보한다.
- [ ] 컨테이너에서 75 및 84 계열 Chromium의 정확한 패치 버전과 바이너리 출처를 고정한다. 로컬 HTTP 페이지와 raw CDP `Page.navigate`·`Runtime.evaluate` 호출을 먼저 확인한다. Chromium 사용 시 기록에 제품명과 OS를 적는다. 기준 산출물이 있으면 ESM 및 UMD로 두 코덱을 한 번씩 구동해 기존 환경에서 재현되는 실패를 남긴다.
- [ ] `engines.node`, 현재 외부 사용 방식 및 tarball 기준으로 소비 계약을 고정한다. 버전 불일치, MIME 불일치, 잘못된 URL, 모노·스테레오 및 대용량 인코딩을 기존 테스트와 대조한다.

## 2. pnpm/Turbo와 tsdown 전환

- [ ] audr의 workspace 및 Turbo 작업 관계를 재사용한다. 공개 패키지를 `packages/wasm-media-encoders`로 옮기고 루트를 `private: true`로 둔다. 서브모듈 경로 변경 후 새 clone에서 세 SHA가 같은지 확인한다. 배포용 README와 LICENSE를 공개 패키지에 포함한다.
- [ ] WASM 컴파일과 JS 번들링을 별도 명령으로 둔다. 패키지 `build`는 WASM 성공 후 tsdown을 실행하고 demo는 `^build`에 의존한다. Turbo에 `dist/**`, `wasm/**`를 출력으로 지정한다. 네이티브 도구 버전·gitlink가 캐시 입력에 반영됨을 입증할 때까지 라이브러리 빌드 캐시를 끈다. 반복 빌드와 병렬 빌드에서 오래된 JS/WASM 조합 또는 산출물 삭제가 없는지 확인한다.
- [ ] `src/index.ts`에서 `dist/index.cjs`, `dist/es/index.mjs`, `dist/esnext/index.mjs`를 만들고 `src/umd.ts`에서 `dist/umd/WasmMediaEncoder.min.js`를 만든다. 일반 브라우저 ESM 및 UMD는 `chrome75`로 시작한다. CJS는 기존 Node 계약에 맞춰 타깃을 정한다. UMD의 `WasmMediaEncoder` 전역과 버전 고정 외부 WASM URL을 유지한다.
- [ ] 1단계 WASM으로 tsdown을 먼저 검증한다. 인라인 형식은 기존 base64 data URL을 유지한다. tsdown 플러그인에서 빌드된 두 바이너리를 문자열 모듈로 취급하고 tarball의 `wasm/*.wasm`도 함께 제공한다. `createEncoder`의 URL, data URL, `ArrayBuffer`, `Uint8Array`, `WebAssembly.Module` 입력을 테스트한다. `instantiateStreaming` 및 기존 비스트리밍 경로를 모두 실행한다.
- [ ] 안정 TypeScript 7로 라이브러리와 데모의 `tsc --noEmit`, tsdown 선언 생성, ESM/CJS 소비자 선언 해석, Vitest를 검증한다. 선언이 `dist` 실제 파일을 가리키도록 조건별 `types`를 명시하고 설치한 별도 소비자에서 타입을 검사한다. 7의 선언 생성기만 막히면 TypeScript 7의 선언 출력과 tsdown JS 빌드를 분리하는 방법을 확인한다. 고정 버전 조합에서 타입 검사·선언 생성·소비자 검사 중 해결 불가한 항목이 남으면 재현 명령과 오류를 기록하고 6으로 동일 검증을 수행한다. [TypeScript 7 발표](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/), [tsdown 선언 설정](https://tsdown.dev/options/dts)
- [ ] Oxlint/Oxfmt를 추가하고 생성물, 바이너리, 서브모듈을 검사 대상에서 제외한다. 새 스크립트로 빌드와 테스트가 통과한 뒤 Rollup 플러그인·SWC·Yarn PnP·`corepack.tgz`를 제거한다. `@swc/helpers`와 직접 `tslib` 의존성은 dist 사용 여부를 확인하고 제거한다. CI 및 로컬 명령은 `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm check-types`, `pnpm test`, `pnpm build`로 통일한다.

## 3. 구형 의존성 및 WASM 도구 정리

- [ ] Vitest를 호환되는 지원 버전으로 올린다. `wav`와 `@types/wav`는 테스트 전용 RIFF PCM16 fixture 읽기로 대체한다. 기존 `test.wav`의 채널 수·샘플레이트·샘플 수·PCM 값을 비교한다. 커스텀 matcher의 `snapshotState._updateSnapshot` 접근을 제거하고 10개 바이너리를 공개 API 또는 직접 Buffer 비교로 검증한다. 누락 파일 및 바이트 차이는 실패로 처리한다.
- [ ] 코덱 SHA를 고정한 채 지원되는 Emscripten/Binaryen 조합을 후보로 시험한다. 실행 경로를 SDK 환경 또는 명시 설정으로 받는다. 버전 정보, MIME, `_initialize`, 메모리 증가 및 기존 ABI를 비교한다. 최소 WASM 기능을 기준으로 SIMD, 메모리 공유/스레드 요구, JS↔WASM i64 BigInt 경계 등의 유입을 검사한다. `wasm-objdump` 등으로 두 바이너리를 확인하고 75·84 브라우저에서 검증한다. [Emscripten 기능 매트릭스](https://chromium.googlesource.com/external/github.com/emscripten-core/emscripten/%2B/f0299013de3f824c908987b7ddffede0c447c63f/tools/feature_matrix.py)
- [ ] LAME 포크, libogg, libvorbis의 업스트림 태그·보안 수정·포크 패치를 목록화한다. 현재 포맷을 지원하는 후보를 한 번에 하나씩 바꾸고 기존 스냅샷 및 브라우저 스모크를 실행한다. 바이트가 달라지면 원인을 기록하고 별도 디코더로 재생 가능 여부, 채널, 샘플레이트, 길이를 확인한 뒤 스냅샷 갱신을 판단한다. ABI·출력·브라우저 조건을 지키는 후보가 없으면 코덱별 잔존 사유와 버전을 문서화한다.
- [ ] `pnpm audit`, `pnpm audit --prod`와 네이티브 라이브러리 검토 결과를 기록한다. 패키지 JS 도구 교체와 WASM 도구·코덱 갱신을 각각 검증 가능한 변경으로 남긴다. 첫 기준과 동일한 입력에서 크기 및 테스트 결과를 비교한다.

## 4. apps/demo 제공

- [ ] `apps/demo`는 비공개 Vite + TypeScript 앱으로 만든다. `workspace:*`를 통해 공개 패키지 이름에서 import한다. 사용자가 로컬 오디오를 고르거나 내장 샘플을 선택하고 MP3/Ogg를 선택한 뒤 변환·미리 듣기·다운로드할 수 있게 한다. 오디오 파일은 브라우저에서 처리한다.
- [ ] 입력은 Web Audio로 디코딩하고 모노·스테레오 PCM을 공개 API로 인코딩한다. 지원하지 않는 채널 또는 디코딩 오류를 표시한다. 청크별 `encode`와 `finalize` 반환값은 다음 호출 전에 복사한다. 반환값이 WASM 메모리 뷰이기 때문이다. 다시 변환할 때 이전 object URL을 회수한다.
- [ ] Vite production target을 `chrome75`로 시작한다. 로컬 파일은 구형 Chrome에서 지원되는 `FileReader.readAsArrayBuffer`를 사용한다. 기본 CSS로 구성하고 최종 CSS에서 `@layer`, `:has()`, native nesting 등 하한 미지원 기능을 검사한다. `pnpm dev`와 `pnpm --filter demo preview` 실행 절차를 README에 적는다.

## 5. 패키지 및 브라우저 최종 판정

- [ ] `pnpm --filter wasm-media-encoders pack` 결과를 임시 프로젝트에 설치한다. `import`와 `require`, `./esnext`, 4개 WASM alias, 선언 타입, UMD 경로, README/LICENSE, 미포함 개발 파일 및 JS/WASM 버전 일치를 검사한다. 더미 버전 불일치와 MIME 교차 입력은 예상 메시지로 거부되어야 한다.
- [ ] 일반 CI에서 산출물 JS 문법과 미지원 API, 데모 CSS, WASM 2개의 기능을 검사한다. 산출물이 없으면 실패시킨다. Node 전용 CJS와 소비자가 번들링하는 `esnext`는 각각의 계약을 검사한다. 라이브러리 ESM은 데모 빌드와 별개로 tarball에서 직접 로드한다.
- [ ] 격리 브라우저에서 같은 빌드로 ESM 인라인 WASM, UMD 외부 WASM, 데모 파일 변환의 3개 경로를 MP3·Ogg 각각 실행한다. UMD 요청은 버전 경로까지 확인하며 로컬 tarball로 공급한다. 올바른 `application/wasm` 응답과 실제 인코딩·다운로드 결과를 확인한다. 경로당 오류 0건, 버전당 6개 핵심 성공 사례와 파일 디코딩 실패 시 오류 표시 1개를 통과 조건으로 둔다. 데모 미리 듣기는 PCM 원본과 브라우저의 인코딩 결과 디코딩을 확인한다.
- [ ] 최신 Chromium에서도 같은 세트를 실행한다. 레거시 실행은 릴리스 전 또는 브라우저 런타임·코덱·번들러 변경 시 수행한다. 버전별 실제 바이너리, 산출물 SHA 또는 커밋, 실행 건수·실패·미실행을 기록한다. 75 자체의 제약으로 84를 선택하는 경우에만 필요한 타깃 설정을 갱신하고 최종 산출물로 84를 다시 확인한다. 75 실행 환경만 확보하지 못한 경우에는 호환 빌드 목표를 유지할 수 있으며 문서상 지원 하한은 84다.

## 리뷰 초점

- 공개 경로가 빌드 직후 존재해도 tarball에서 사라질 수 있다. 설치한 소비자에서 검사한다.
- 예전 SDK 결과를 캐시에서 읽으면 JS/WASM 버전이 어긋날 수 있다. 새 clone 및 재빌드에서 확인한다.
- 다른 MIME 또는 버전의 WASM을 받는 경우 오류 메시지와 발생 시점을 비교한다.
- 반복 인코딩과 메모리 증가 시 출력 버퍼 뷰가 무효화될 수 있다. 대용량 테스트 및 데모 청크 복사를 확인한다.
- 빌드가 성공해도 최종 JS API, CSS 또는 WASM 기능이 구형 Chrome에서 실패할 수 있다. 최종 산출물을 실제 대상 버전으로 검사한다.

## 실행 결과

- 개발·CI는 Node.js 22.24.0과 pnpm 12.26.0으로 실행했다. 빌드 및 타입 검사는 TypeScript 7.0.2를 사용했다.
- 기준 커밋에서 Emscripten 2.0.8 WASM 빌드와 Vitest 1 테스트 36건을 재현했다. 기존 skip은 4건이다. 구형 Chromium 검증의 비교 배포본은 공개 0.7.0 tarball을 사용했다. 기준 tarball 자체의 브라우저 검증은 미실행이다.
- 새 체크아웃에서 서브모듈 3개 초기화, frozen-lockfile 설치, `pnpm verify`를 실행했다. Turbo 작업 7건, Vitest 36건이 통과했다. 실패 0건과 기존 skip 4건이다.
- Linux Chromium 75.0.3738.0, Chromium 84.0.4147.0, Chrome for Testing 160.0.8195.19에서 각각 7건이 통과했다. ESM 인라인 WASM, UMD 외부 WASM, 데모 인코딩·디코딩·다운로드를 시험했다.
- 실제 `pnpm pack` 산출물은 13개 파일이다. Node.js 10.24.1에서 두 코덱의 CJS 인코딩을 확인했다. TypeScript 5.4.3으로 ESM/CJS 선언 사용을 확인했다. `pnpm audit`와 `pnpm audit --prod`의 알려진 취약점은 0건이다.
- libogg 1.3.6을 반영했다. Emscripten 변경으로 MP3 8 kbps 기대값 1개에서 13바이트가 바뀌었다. FFmpeg로 변경 전후를 디코딩했고 둘 다 8 kHz, 2채널, 1.152초였다. 나머지 기대값 9개는 바이트 비교를 통과했다.
- Emscripten 기본 스택 변경으로 Ogg 인코딩에서 메모리 범위 오류가 발생해 5 MiB 스택을 명시했다. Node.js 10에서 지원하지 않는 WASM 기능을 제한하고 Binaryen MVP 검증을 적용했다.
- tsdown은 TypeScript 7.0 선언 생성기의 향후 지원 종료 경고를 출력했다. Vite는 인라인 WASM을 포함하는 데모 청크 크기 경고를 출력했다. GitHub Actions 원격 실행과 npm 게시는 미실행이다.
