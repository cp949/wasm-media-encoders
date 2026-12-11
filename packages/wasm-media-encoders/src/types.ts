import type { CodecName } from "./generated/codec-info";

/** WASM 메모리에서 복사한 출력. 다음 호출이나 해제 뒤에도 보관할 수 있다. */
export type EncodedBytes = Uint8Array<ArrayBuffer>;

/** `wasm` 입력. 문자열·URL은 `fetch`로 읽고, 바이트와 `WebAssembly.Module`은 그대로 쓴다. */
export type WasmSource = string | URL | ArrayBuffer | Uint8Array | WebAssembly.Module;

export interface LoadOptions {
  /** 생략하면 패키지의 WASM을 쓴다. */
  wasm?: WasmSource;
  /** 취소하면 `aborted`로 거부한다. */
  signal?: AbortSignal;
}

/** 출력 형식. 컨테이너 옵션을 쓰면 세션과 결과에 선택된 형식을 싣는다. */
export interface AudioFormat {
  /** 예: `"audio/ogg"`. `Blob`의 `type`과 다운로드에 쓴다. */
  readonly mimeType: string;
  /** 코덱까지 밝힌 MIME. 예: `'audio/ogg; codecs="opus"'`. `canPlayType`·`isTypeSupported`에 쓴다. */
  readonly mimeTypeWithCodecs: string;
  /** 점 없는 확장자. 예: `"opus"`. */
  readonly extension: string;
}

export interface CodecInfo extends AudioFormat {
  readonly name: CodecName;
}

export interface SessionOptions {
  /** 입력 채널 수. */
  channels: 1 | 2;
  /** 입력 샘플레이트(Hz). */
  sampleRate: number;
  /**
   * 기본 `true`. 청크로 인코딩하는지와 무관하다. 청크를 모아 저장하거나 파일에 쓰면서
   * `finish().patches`를 이미 내보낸 앞쪽 바이트에 적용할 수 있으면 `true`로 둔다.
   * 이미 보낸 바이트를 다시 쓸 수 없는 소비자(네트워크 전송 등)만 `false`로 둔다.
   * `false`면 MP3는 맨 앞 빈 Xing/Info 프레임과 길이 정보를 만들지 않고,
   * FLAC은 STREAMINFO의 총 샘플 수와 MD5를 채우지 않는다(MD5 계산도 생략해 처리량이 약 8~11% 높다).
   * WebM Opus는 `false`면 재생 길이와 탐색 인덱스를 만들지 않는다. Ogg Vorbis와 Ogg Opus에는 영향이 없다.
   */
  patchable?: boolean;
}

/**
 * 세션이 이미 내보낸 출력의 앞쪽 바이트를 덮어쓰는 패치.
 * `finish()`가 끝나야 알 수 있는 값(MP3 Xing/Info 태그, FLAC STREAMINFO 등)을 채운다.
 */
export interface OutputPatch {
  /**
   * `encode()`와 `finish()`가 반환한 바이트를 순서대로 이은 전체 출력 안의 절대 위치.
   * `applyPatches`에 청크 목록을 넘겨도 같은 기준이다(청크 길이의 합 안의 위치).
   */
  offset: number;
  /** `offset`부터 이 바이트 수만큼을 덮어쓴다. */
  bytes: EncodedBytes;
}

export interface FinishResult {
  /** 남은 출력. */
  tail: EncodedBytes;
  /**
   * 이미 내보낸 출력에 `applyPatches`로 적용할 패치. 적용하지 않은 출력도 유효하지만
   * MP3 길이, FLAC 총 샘플 수와 MD5, WebM Opus 재생 길이와 탐색 인덱스 위치는 패치로 채운다.
   * `patchable: false`이거나 패치가 없는 코덱이면 빈 배열이다.
   */
  patches: readonly OutputPatch[];
}

/**
 * 인코딩 세션. WASM 인스턴스 하나와 인코더 하나를 소유한다.
 * 실패 뒤에는 항상 `dispose()`한다. `invalid-pcm`만 같은 세션에서 다시 시도할 수 있다.
 */
export interface EncoderSession extends AudioFormat {
  /** 채널별 PCM을 인코딩한다. 입력 길이에는 제한이 없다. 반환한 바이트는 보관해도 된다. */
  encode(pcm: readonly Float32Array[]): EncodedBytes;
  /** 남은 출력과 패치를 한 번만 반환한다. */
  finish(): FinishResult;
  /** WASM 자원을 해제한다. 여러 번 호출해도 된다. */
  dispose(): void;
}

export type EncodeAudioOptions<Options> = Omit<SessionOptions, "channels"> &
  Options & {
    /** 채널별 샘플. 채널 수는 `pcm.length`이고 1 또는 2여야 한다. */
    pcm: readonly Float32Array[];
    /**
     * 취소 신호. 있을 때만 30 ms마다 이벤트 루프에 양보해 취소를 관찰한다.
     * 없으면 호출한 스레드를 끝까지 점유한다. 메인 스레드에서는 신호를 주거나 Worker를 쓴다.
     */
    signal?: AbortSignal;
    /** 청크를 쓸 때마다 지금까지 처리한 누적 프레임 수를 받는다. */
    onProgress?: (encodedFrames: number) => void;
  };

export interface EncodedAudio extends AudioFormat {
  /** 패치를 적용한 전체 출력. */
  bytes: EncodedBytes;
}

/**
 * 컴파일한 WASM 모듈과 코덱 메타데이터를 가진 핸들. 네이티브 자원이 없어 해제할 것이 없다.
 * 세션은 인스턴스를 직접 참조하므로 세션이 살아 있는 동안 핸들을 놓아도 된다.
 */
export interface LoadedCodec<Options> extends CodecInfo {
  /** 컴파일된 모듈. Worker로 `postMessage`하거나 다른 `loadCodec`의 `wasm` 입력으로 쓸 수 있다. */
  readonly module: WebAssembly.Module;
  /**
   * 인스턴스를 만들고 세션을 연다. 인스턴스마다 WASM 메모리(초기 약 21 MiB)가 따로라
   * 세션을 동시에 여러 개 써도 안전하지만 메모리는 세션 수에 비례한다.
   * Chromium 75·84의 메인 스레드는 동기 인스턴스 생성을 거부하므로 비동기다.
   */
  createSession(options: SessionOptions & Options): Promise<EncoderSession>;
  /** 세션을 열어 전체 PCM을 인코딩하고 패치까지 적용한 결과를 반환한다. 성공·실패 모두 세션을 해제한다. */
  encodeAudio(options: EncodeAudioOptions<Options>): Promise<EncodedAudio>;
}
