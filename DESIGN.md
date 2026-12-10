# 설계 색인

| 문서 | 주제 |
| --- | --- |
| [ADR-0001](docs/adr/0001-chrome-75-browser-floor.md) | Chrome 75 지원 하한과 Chrome 84 검증 계약 |
| [WASM 빌드와 로딩](docs/design/01-wasm-build-and-load.md) | 산출물 순서, JS/WASM ABI, 출력 버퍼 소유권 |
| [인코더 성능 비교](docs/design/02-encoder-performance.md) | Worker 적용 전후 다운로드, 처리량, 메인 스레드 점유, 메모리 |
| [종료 후 패치 계약](docs/design/03-post-finish-patches.md) | VBR MP3·FLAC 헤더 값을 `finish()` 뒤에 덮어쓰는 `patches()` 계약과 ABI 3 제안 |
| [공개 API와 WASM ABI 재설계](docs/design/04-api-redesign.md) | `loadCodec` 핸들, `finish()` 반환 형태, `patchable`, 오류 코드, Worker 헬퍼, ABI 4와 코덱 단일 원본 |
