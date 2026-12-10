---
status: accepted
date: 2026-12-10
---

# 0001. 브라우저 하한으로 Chrome 75를 지원한다

## 결정

- 공개 ESM과 데모의 빌드 타깃은 `chrome75`다.
- Chrome 75를 지원 하한으로 유지한다. Chrome 84도 별도로 실행해 검증한다. 75 지원을 유지하기 어려운 경우 근거를 기록하고, 하한을 84로 바꾸기 전에 84 실측을 통과한다.
- 라이브러리에서 전역 polyfill을 주입하지 않는다. 없는 API는 호환 경로로 다룬다. 데모 입력은 `FileReader.readAsArrayBuffer`를 사용한다.

## 근거와 검증

- JS 타깃 설정은 문법을 낮춘다. 구형 브라우저의 런타임 API와 WASM opcode는 산출물 검사와 실제 실행에서 확인한다.
- 네이티브 빌드에서 WASM MVP 기능을 검사한다. 브라우저의 JS 타깃과 별도로 관리한다. [WASM 빌드와 로딩](../design/01-wasm-build-and-load.md)
- 테스트는 Linux Chromium 75.0.3738.0과 84.0.4147.0을 네트워크가 격리된 컨테이너에서 구동한다. 로컬 HTTP 서버에서 production 파일을 제공한다. raw CDP로 기본·코덱별 ESM의 MP3·Ogg 인코딩과 데모 변환을 각각 확인한다.
- 지원 판정에 쓸 명령과 실행 시점은 [검증 게이트](../agents/workflow-shared.md#검증-게이트)에 둔다. 정적 검사는 파일 수준의 호환성 위험을 줄인다. 브라우저 실행 결과에는 실제 사용한 제품명·버전을 남긴다. GitHub Actions는 push와 PR마다 Chromium 75와 84를 자동 실행해, Worker 헬퍼와 로더처럼 하한을 깨기 쉬운 변경을 병합 전에 잡는다.

참고. [레거시 Chrome 지원 가이드](https://gist.github.com/cp949/0e4e5704412e0540ec63341bd7b7db3d)

## ESM 배포 검증 기록

- 기준 커밋 `6e281fe`에서 Node.js 22.24.0과 pnpm 12.26.0으로 `pnpm verify`를 실행했다. Turbo 7개 작업, Vitest 52건, npm tarball 소비와 브라우저 정적 검사를 통과했다. 실패와 skip은 0건이다.
- 같은 production 산출물로 Linux Headless Chromium 75.0.3738.0 및 84.0.4147.0에서 각각 12건을 통과했다. 실패 0건이다. 기본·코덱별 ESM의 MP3·Ogg 청크·단발 변환과 데모의 실제 파일 변환·디코딩·다운로드를 확인했다.
- 데모 최초 화면의 WASM 요청은 0건이다. MP3와 Ogg의 첫 변환마다 선택한 WASM만 1건 요청했다. Chrome 75 하한을 유지한다.

## Worker 적용 뒤 최종 검증

- Node.js 22.24.0과 pnpm 12.26.0에서 `pnpm verify`를 새로 실행했다. Turbo 7개 작업, Vitest 52건, tarball 타입·실행 검사와 설치한 tarball의 README JavaScript 예제 3건이 통과했다.
- 같은 production 산출물로 Linux Headless Chromium 75.0.3738.0과 84.0.4147.0에서 각각 17건을 통과했다. 두 코덱의 파일 변환·다운로드, 60초 입력에서 진행률·취소·즉시 재시도, Worker 오류 뒤 화면 복구를 확인했다. 데모 초기 WASM 요청은 0건이며, 각 코덱 변환은 해당 WASM만 요청했다.
- FFmpeg 7.0.2에서 모노·스테레오 정상 출력 4건과 손상·빈·잘린 출력 거부 12건을 확인했다. 실행한 검증의 실패와 skip은 0건이다.
- Chrome 75 하한을 유지한다. Linux Chromium 이외의 브라우저, 저장소 밖 소비 앱, npm 게시와 배포는 이 검증 범위에 포함하지 않았다.
