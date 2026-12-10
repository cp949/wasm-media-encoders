/** `EncoderError.code`의 값. 호출자는 메시지가 아니라 이 값으로 분기한다. */
export type ErrorCode =
  | "invalid-option"
  | "invalid-pcm"
  | "invalid-state"
  | "unsupported-codec"
  | "wasm-load-failed"
  | "wasm-incompatible"
  | "encoder-init-failed"
  | "encode-failed"
  | "out-of-memory"
  | "invalid-patch"
  | "aborted"
  | "worker-failed";

export interface EncoderErrorOptions {
  /** 코덱 내부의 반환값. 진단용이다. */
  nativeCode?: number;
  cause?: unknown;
}

/**
 * 이 패키지가 던지는 모든 오류. 메시지는 영어 기술 문장이고, 분기는 `code`로 한다.
 * 취소(`aborted`)의 `name`은 DOM 관례를 따라 `"AbortError"`다.
 */
export class EncoderError extends Error {
  readonly code: ErrorCode;
  readonly nativeCode?: number;
  readonly cause?: unknown;
  /**
   * 같은 세션을 계속 쓸 수 있으면 true. `invalid-pcm`만 true다.
   * 그 밖의 세션 오류는 `dispose()`만 할 수 있다. 실패 뒤에는 항상 `dispose()`하는 것이 안전하다.
   */
  readonly recoverable: boolean;

  constructor(code: ErrorCode, message: string, options: EncoderErrorOptions = {}) {
    super(message);
    this.name = code === "aborted" ? "AbortError" : "EncoderError";
    this.code = code;
    this.recoverable = code === "invalid-pcm";
    if (options.nativeCode !== undefined) this.nativeCode = options.nativeCode;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/** `signal`이 이미 취소됐으면 `aborted`로 던진다. `signal.reason`은 Chrome 98부터라 `cause`로만 싣는다. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortedError(signal);
}

export function abortedError(signal?: AbortSignal): EncoderError {
  return new EncoderError("aborted", "The operation was aborted", {
    cause: (signal as { reason?: unknown } | undefined)?.reason,
  });
}
