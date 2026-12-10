import type { ErrorCode } from "@cp949/wasm-media-encoders";
import { EncoderError } from "@cp949/wasm-media-encoders/worker";

/** 오류 코드별 한국어 문구. 코드가 빠지면 컴파일 오류가 난다. */
const messages = {
  "invalid-option": "옵션 값이 허용 범위를 벗어났거나 형식이 올바르지 않습니다.",
  "invalid-pcm": "입력 오디오의 채널 수나 길이가 올바르지 않습니다.",
  "invalid-state": "인코더 호출 순서가 올바르지 않습니다. 페이지를 새로 고친 뒤 다시 시도하세요.",
  "unsupported-codec": "지원하지 않는 변환 형식입니다.",
  "wasm-load-failed":
    "인코더(WASM)를 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도하세요.",
  "wasm-incompatible":
    "인코더(WASM)가 화면 코드와 맞지 않습니다. 페이지를 새로 고쳐 최신 파일을 받으세요.",
  "encoder-init-failed": "인코더가 현재 옵션이나 샘플레이트를 받아들이지 않았습니다.",
  "encode-failed": "인코딩 중 오류가 발생했습니다.",
  "out-of-memory": "인코딩에 필요한 메모리를 확보하지 못했습니다. 더 짧은 파일로 시도하세요.",
  "invalid-patch": "출력 파일의 헤더 값을 갱신하지 못했습니다.",
  aborted: "변환을 취소했습니다.",
  "worker-failed": "인코딩 Worker가 실패했습니다. 다시 변환하면 Worker를 새로 만듭니다.",
} as const satisfies Record<ErrorCode, string>;

/**
 * 화면에 보일 오류 문구. `EncoderError`는 `code`로 한국어 문구를 고르고 원문(영어)을 덧붙인다.
 * 원문에는 어느 값이 틀렸는지 같은 진단 정보가 있다. Worker에서 온 오류도 클라이언트가
 * `EncoderError`로 복원하므로 같은 경로로 판별한다.
 * `EncoderError`가 아닌 오류(데모가 직접 던진 것)는 문구를 그대로 쓴다.
 */
export function describeError(error: unknown): string {
  if (error instanceof EncoderError) {
    return error.code === "aborted"
      ? messages.aborted
      : `${messages[error.code]} (원문: ${error.message})`;
  }
  return error instanceof Error ? error.message : "오디오 변환에 실패했습니다.";
}

/**
 * 이 오류가 났다면 Worker에서 코덱 로드가 이미 끝났는지. `serveEncoder`는 코덱을 로드한 뒤에
 * `encodeAudio`를 부르고 옵션 검증은 그 안(`createSession`)에서 하므로, 세션 단계의 오류는 로드 성공을 뜻한다.
 * 로드 전에 나거나 전후를 가를 수 없는 코드는 `false`다. 코드가 늘면 분류하도록 컴파일 오류가 난다.
 */
const codecLoadedByCode = {
  "invalid-option": true,
  "invalid-pcm": true,
  "invalid-state": true,
  "encoder-init-failed": true,
  "encode-failed": true,
  "out-of-memory": true,
  "invalid-patch": true,
  // 로드 전에 난다.
  "unsupported-codec": false,
  "wasm-load-failed": false,
  // 로드 검사와 세션 인스턴스 생성 양쪽에서 나므로 가를 수 없다.
  "wasm-incompatible": false,
  // 로드 중 취소와 인코딩 중 취소를 가를 수 없다.
  aborted: false,
  // 버려진 Worker의 핸들은 사라진다.
  "worker-failed": false,
} as const satisfies Record<ErrorCode, boolean>;

export function impliesCodecLoaded(error: unknown): boolean {
  return error instanceof EncoderError && codecLoadedByCode[error.code];
}

/** `EncoderError`의 `code`. 그 밖의 오류는 `undefined`다. */
export function errorCodeOf(error: unknown): ErrorCode | undefined {
  return error instanceof EncoderError ? error.code : undefined;
}
