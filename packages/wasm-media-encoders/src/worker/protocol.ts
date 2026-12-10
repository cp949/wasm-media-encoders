import type { ErrorCode } from "../errors";
import type { EncodedBytes } from "../types";

/** 메인 → Worker. `options`는 `EncodeAudioOptions`에서 `pcm`·`signal`·`onProgress`를 뺀 값이다. */
export type EncodeRequest = {
  type: "encode";
  id: number;
  codec: string;
  options: Record<string, unknown>;
  pcm: Float32Array[];
};

/** 메인 → Worker. 해당 요청의 인코딩을 멈추고 세션을 해제하게 한다. */
export type AbortRequest = { type: "abort"; id: number };

export type WorkerRequest = EncodeRequest | AbortRequest;

/** Worker → 메인. `error`와 `done`은 Worker 쪽 세션을 해제한 뒤에 보낸다. */
export type WorkerResponse =
  | { type: "progress"; id: number; frames: number }
  | {
      type: "done";
      id: number;
      bytes: EncodedBytes;
      mimeType: string;
      mimeTypeWithCodecs: string;
      extension: string;
    }
  | { type: "error"; id: number; code: ErrorCode; message: string; nativeCode?: number };
