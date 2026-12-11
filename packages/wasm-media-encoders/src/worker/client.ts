import { abortedError, EncoderError, type ErrorCode } from "../errors";
import type { CodecName } from "../generated/codec-info";
import type { CodecOptionsMap } from "../generated/registry";
import type { EncodeAudioOptions, EncodedAudio } from "../types";
import type { EncodeWavOptions } from "../wav";
import type { WorkerRequest, WorkerResponse } from "./protocol";

/** 클라이언트가 쓰는 Worker의 최소 모양. `Worker`가 맞는다. 테스트에서는 `MessagePort`로 대신할 수 있다. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error" | "messageerror", listener: (event: unknown) => void): void;
  terminate(): void;
}

export interface EncodeClientOptions {
  /**
   * Worker를 만든다. 첫 요청에서 부르고, Worker가 실패한 뒤 다음 요청에서 다시 부른다.
   * 라이브러리는 Worker를 직접 만들지 않는다. Chrome 75는 module Worker가 없으므로(80부터)
   * 소비자의 번들러가 만든 Worker를 쓴다. 예: Vite의 `new EncodeWorker()`.
   */
  createWorker(): WorkerLike;
}

/**
 * 코덱 이름과 그 코덱의 옵션. `signal`·`onProgress`는 이 쪽에서만 쓰고 Worker로 보내지 않는다.
 * `codec`이 리터럴이면 그 코덱의 옵션만 받는다. 선택 목록의 값처럼 `CodecName` 유니온이면
 * 어느 코덱의 옵션이든 받으므로 짝은 호출자가 맞춘다.
 */
export type ClientEncodeOptions<Name extends CodecName = CodecName> = {
  codec: Name;
} & EncodeAudioOptions<CodecOptionsMap[Name]> &
  TransferOptions;

interface TransferOptions {
  /** `true`면 `pcm`의 `ArrayBuffer`를 Worker로 넘기고 호출자 쪽 버퍼를 분리한다. 기본 `false`(복사). */
  transfer?: boolean;
}

/** Worker 서버에 `wav`를 등록한 경우 쓰는 단발 요청이다. */
export type ClientEncodeWavOptions = { codec: "wav" } & EncodeWavOptions & TransferOptions;

export interface EncodeClient {
  encodeAudio<Name extends CodecName>(options: ClientEncodeOptions<Name>): Promise<EncodedAudio>;
  encodeAudio(options: ClientEncodeWavOptions): Promise<EncodedAudio>;
  /** Worker를 종료하고 진행 중인 요청을 `worker-failed`로 거부한다. 다음 요청에서 Worker를 다시 만든다. */
  terminate(): void;
}

interface Job {
  resolve(result: EncodedAudio): void;
  reject(error: unknown): void;
  onProgress?: (frames: number) => void;
}

/**
 * Worker에서 `encodeAudio`를 실행하는 클라이언트를 만든다. Worker 쪽은 `serveEncoder`가 받는다.
 * 요청은 동시에 여러 개 보낼 수 있고 Worker는 하나를 재사용한다.
 * 취소하면 즉시 `aborted`로 거부하고 Worker에 `abort`를 보낸다. Worker를 죽이는 하드 취소는 `terminate()`다.
 */
export function createEncodeClient({ createWorker }: EncodeClientOptions): EncodeClient {
  let worker: WorkerLike | undefined;
  let nextId = 0;
  const pending = new Map<number, Job>();

  function fail(failed: WorkerLike, message: string, cause?: unknown) {
    // 실패한 Worker는 버린다. 진행 중인 요청은 모두 그 Worker의 것이다.
    if (worker === failed) worker = undefined;
    failed.terminate();
    const error = new EncoderError("worker-failed", message, { cause });
    const jobs = [...pending.values()];
    pending.clear();
    for (const job of jobs) job.reject(error);
  }

  function open(): WorkerLike {
    if (worker) return worker;
    const created = createWorker();
    created.addEventListener("message", ({ data }) => {
      const message = data as WorkerResponse;
      const job = pending.get(message.id);
      if (!job) return; // 이미 취소했거나 끝난 요청의 응답이다.
      if (message.type === "progress") {
        job.onProgress?.(message.frames);
        return;
      }
      pending.delete(message.id);
      if (message.type === "done") {
        const { type: _type, id: _id, ...result } = message;
        job.resolve(result);
      } else {
        job.reject(
          new EncoderError(message.code as ErrorCode, message.message, {
            nativeCode: message.nativeCode,
          }),
        );
      }
    });
    created.addEventListener("error", (event) => {
      (event as { preventDefault?: () => void }).preventDefault?.();
      fail(
        created,
        `Encoding worker failed: ${(event as { message?: string }).message ?? "unknown"}`,
        event,
      );
    });
    created.addEventListener("messageerror", (event) =>
      fail(created, "Encoding worker sent an unreadable message", event),
    );
    worker = created;
    return created;
  }

  return {
    encodeAudio(options: ClientEncodeOptions | ClientEncodeWavOptions) {
      const { signal, onProgress, transfer, pcm, ...rest } = options;
      if (signal?.aborted) return Promise.reject(abortedError(signal));

      return new Promise<EncodedAudio>((resolve, reject) => {
        let target: WorkerLike;
        try {
          target = open();
        } catch (error) {
          reject(
            new EncoderError("worker-failed", "Failed to create encoding worker", { cause: error }),
          );
          return;
        }
        const id = nextId++;
        const onAbort = () => {
          if (!pending.delete(id)) return;
          target.postMessage({ type: "abort", id } satisfies WorkerRequest);
          reject(abortedError(signal));
        };
        const cleanup = () => signal?.removeEventListener("abort", onAbort);
        pending.set(id, {
          resolve: (result) => {
            cleanup();
            resolve(result);
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
          onProgress,
        });
        signal?.addEventListener("abort", onAbort, { once: true });

        const request: WorkerRequest = {
          type: "encode",
          id,
          options: rest,
          pcm: [...pcm],
          codec: rest.codec,
        };
        try {
          // 같은 ArrayBuffer를 두 번 넘기면 DataCloneError라 중복을 뺀다.
          const buffers = transfer ? [...new Set(pcm.map((channel) => channel.buffer))] : [];
          target.postMessage(request, buffers as Transferable[]);
        } catch (error) {
          pending.delete(id);
          cleanup();
          reject(
            new EncoderError("worker-failed", "Failed to send the request to the worker", {
              cause: error,
            }),
          );
        }
      });
    },
    terminate() {
      if (worker) fail(worker, "Encoding worker was terminated");
    },
  };
}
