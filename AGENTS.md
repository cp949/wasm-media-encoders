# 저장소 작업 지침

- 공개 API와 WASM ABI 작업은 [설계 색인](DESIGN.md)과 [용어](CONTEXT.md)를 읽는다.
- 소스·테스트 주석과 문서는 [작성 스타일](docs/agents/writing-styles.md)을 따른다.
- 테스트 추가·수정과 실행 범위는 [테스트 작성과 유지](docs/agents/testing.md)를 따른다.
- 검증과 변경 범위 기록 방법은 [공통 워크플로](docs/agents/workflow-shared.md)를 따른다.
- 사용자가 `qq-workflow`를 지정한 작업은 [qq-workflow](docs/agents/qq-workflow.md)를 따른다.

## 문서 위치

- `docs/adr/`는 브라우저 하한처럼 여러 산출물에 영향을 주는 결정을 기록한다.
- `docs/design/`은 코드만 읽어서는 파악하기 어려운 모듈 경계, 불변식, 근거를 기록한다. 새 설계 문서는 `DESIGN.md`에도 추가한다.
- 사용자용 실행 절차는 루트 `README.md`, 설치 방법과 공개 API 예제는 패키지의 `README.md`에 둔다.
