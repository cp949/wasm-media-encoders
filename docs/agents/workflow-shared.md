# 공통 워크플로

`qq-workflow`와 일반 작업의 변경 범위, 검증, 리뷰에 적용한다.

## 변경 범위와 리뷰

- 착수 시 `git status --short`와 `git rev-parse HEAD`를 기록한다. 이 저장소의 기준 브랜치는 `main`이며, 이어받는 작업은 기존 작업 브랜치를 사용한다.
- 리뷰는 정해진 착수 커밋 이후의 diff와 관련 미추적 파일을 함께 본다. 커밋 범위만 리뷰할 때는 시작·끝 SHA를 고정한다.
- `qq-workflow`는 한 diff에서 완료 조건을 판정할 수 있는 작업에 사용한다. 변경이 서로 독립적이면 계획에서 나눈다.
- 작업 브랜치 커밋, 대상 브랜치 통합, push, 태그, 게시의 권한을 각각 확인한다. `qq-workflow`의 계획 승인은 계획 범위의 구현과 검증에 적용한다.
- 리뷰에서는 완료 조건을 실측 결과와 대조한다. 독립 리뷰가 필요한 범위에서는 읽기 전용 리뷰어가 패키지 계약, 검증 누락과 변경 제약을 확인한다.
- `blocker`는 진행을 막는 오류 또는 미결 결정이다. `major`는 기능 회귀 또는 필요한 검증 누락이다. `minor`는 기능에 영향이 없는 문서·이름·스타일 문제다. 수정하거나 판단한 근거를 [리뷰 템플릿](templates/REVIEW-NN.md)에 남긴다.

## 검증 게이트

| 변경 범위 | 검증 |
| --- | --- |
| 문서만 변경 | `git diff --check`, 로컬 참조와 명령의 실제 경로 대조 |
| 패키지·데모 코드, 빌드·검증 설정 | 관련 테스트 후 `pnpm verify`(외부 디코더 검사 `pnpm test:decoder` 포함, FFmpeg 7.0.2 필요). 검증 환경은 루트 README를 참조 |
| 브라우저 API·CSS·번들·WASM 변경 또는 릴리스 준비 | 최종 산출물로 `pnpm test:browser:legacy 75` 및 `pnpm test:browser:legacy 84` |
| 공개 API·타입·배포 경로 또는 WASM ABI 변경 | `pnpm verify`의 tarball 소비 검사와 영향을 받는 런타임에서 실제 설치 검증 |

동일한 검증 입력으로 이미 실행한 결과는 재사용으로 표시한다. 새 실행, 재사용, 미실행을 구분하고 실패 수와 범위를 기록한다.

GitHub Actions의 `Verify`는 push와 PR에서 개발 이미지를 빌드하고 `pnpm verify`를 실행한 뒤, 같은 빌드로 Chromium 75와 84를 차례로 검사한다. 앞 단계가 실패하면 뒤 단계는 실행하지 않는다. 수동 실행(`workflow_dispatch`)도 같은 단계를 거친다. 러너의 원격 실행 결과는 해당 run에서 확인한다. 브라우저 하한 근거는 [ADR-0001](../adr/0001-chrome-75-browser-floor.md)에 둔다.

## 로컬 커밋 훅

`.githooks/pre-commit`은 저장소의 검증 환경에서 `pnpm verify`를 실행한다. 검사는 작업 트리의 현재 파일을 사용한다. 훅은 다음 명령으로 활성화한다. 이 설정은 연결된 worktree가 공유한다.

```sh
git config --local core.hooksPath .githooks
```
