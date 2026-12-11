import { EncoderError, throwIfAborted } from "../errors";
import type { EncodedAudio, LoadedCodec, LoadOptions } from "../types";
import type { WorkerRequest, WorkerResponse } from "./protocol";

// 서버는 `encodeAudio`만 부른다. `encodeWav`처럼 코덱 핸들이 아닌 단발 인코더도 등록할 수 있다.
type AudioEncoder = Pick<LoadedCodec<never>, "encodeAudio">;

/** 코덱 이름별 `loadCodec`. 소비자가 고르므로 고르지 않은 코덱의 WASM은 번들에 들어가지 않는다. */
export type CodecLoaders = {
  readonly [name: string]: (options?: LoadOptions) => Promise<AudioEncoder>;
};

/** `postMessage`와 `message` 수신만 쓰는 최소 스코프. Worker의 `self`와 Node의 `MessagePort`가 맞는다. */
export interface ServerScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

function toResponse(id: number, error: unknown): WorkerResponse {
  if (error instanceof EncoderError) {
    return {
      type: "error",
      id,
      code: error.code,
      message: error.message,
      ...(error.nativeCode !== undefined && { nativeCode: error.nativeCode }),
    };
  }
  return {
    type: "error",
    id,
    code: "worker-failed",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Worker 쪽에서 인코딩 요청을 처리한다. Worker 파일에서 한 번 호출한다.
 *
 * - 코덱은 이름별로 처음 요청받을 때 한 번만 불러와 재사용한다. 로드가 실패하면 다음 요청에서 다시 시도한다.
 * - 요청마다 내부 `AbortController`를 만들어 `encodeAudio`에 넘기므로 항상 이벤트 루프에 양보하고,
 *   `abort` 메시지를 받을 수 있다.
 * - 요청은 도착 순서대로 하나씩 처리한다. 취소한 요청의 세션 해제가 끝난 뒤에 다음 요청이 시작하므로
 *   Worker의 WASM 메모리는 세션 하나분(약 21 MiB)으로 묶인다. 대기 중에 취소된 요청은 시작하지 않는다.
 * - `done`과 `error` 응답은 `encodeAudio`가 세션을 해제한 뒤에 보낸다.
 */
export function serveEncoder(
  loaders: CodecLoaders,
  scope: ServerScope = self as unknown as ServerScope,
): void {
  const handles = new Map<string, Promise<AudioEncoder>>();
  const jobs = new Map<number, AbortController>();
  let queue: Promise<void> = Promise.resolve();

  function getCodec(name: string) {
    if (!Object.prototype.hasOwnProperty.call(loaders, name)) {
      return Promise.reject(new EncoderError("unsupported-codec", `Unsupported codec: ${name}`));
    }
    let handle = handles.get(name);
    if (!handle) {
      handle = loaders[name]();
      handles.set(name, handle);
      handle.catch(() => handles.delete(name));
    }
    return handle;
  }

  function post(response: WorkerResponse, transfer: Transferable[] = []) {
    scope.postMessage(response, transfer);
  }

  async function run(
    { id, codec, options, pcm }: Extract<WorkerRequest, { type: "encode" }>,
    controller: AbortController,
  ) {
    try {
      // 대기하는 동안 취소됐으면 코덱 로드와 세션 생성 없이 끝낸다.
      throwIfAborted(controller.signal);
      const handle = await getCodec(codec);
      const { bytes, ...format }: EncodedAudio = await handle.encodeAudio({
        ...options,
        pcm,
        signal: controller.signal,
        onProgress: (frames: number) => post({ type: "progress", id, frames }),
      } as never);
      // 결과 버퍼 전체를 쓸 때만 넘긴다. 일부만 보는 view의 버퍼를 넘기면 다른 바이트까지 분리된다.
      const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
      post({ type: "done", id, bytes, ...format }, whole ? [bytes.buffer] : []);
    } catch (error) {
      post(toResponse(id, error));
    } finally {
      jobs.delete(id);
    }
  }

  scope.addEventListener("message", ({ data }) => {
    const message = data as WorkerRequest | undefined;
    if (message?.type === "abort") jobs.get(message.id)?.abort();
    else if (message?.type === "encode") {
      const controller = new AbortController();
      jobs.set(message.id, controller);
      queue = queue.then(() => run(message, controller));
    }
  });
}
