import { concatBytes } from "./bytes";
import { abortedError, EncoderError, throwIfAborted } from "./errors";
import { applyPatches } from "./patches";
import type { EncodedAudio, EncodedBytes, EncoderSession, SessionOptions } from "./types";
import { getFrameCount, maxPcmBlockFrames } from "./wasm/session";

// 이 간격마다 이벤트 루프에 양보한다. 브라우저의 긴 작업 기준(50 ms)보다 짧게 잡는다.
const yieldIntervalMs = 30;

/**
 * 이벤트 루프에 양보하는 함수를 만든다. 양보해야 같은 스레드의 `abort()`와 Worker의 취소 메시지가
 * 루프 안에서 보인다. `setTimeout(0)`은 중첩 4 ms 하한과 백그라운드 탭의 1초 하한 때문에
 * 처리량을 깎으므로 `MessageChannel`을 쓴다. 쓰고 나면 `close()`한다.
 */
function createYielder() {
  const { port1, port2 } = new MessageChannel();
  let resume: (() => void) | undefined;
  port1.onmessage = () => resume?.();
  return {
    yield: () =>
      new Promise<void>((resolve) => {
        resume = resolve;
        port2.postMessage(null);
      }),
    close() {
      port1.close();
      port2.close();
    },
  };
}

interface Encodable {
  createSession(options: never): Promise<EncoderSession>;
}

/**
 * 전체 PCM을 인코딩해 패치를 적용한 결과를 반환한다. 성공과 실패 양쪽에서 세션을 해제한다.
 * 진행률 간격을 WASM 블록 크기(`maxPcmBlockFrames`)와 맞춰, `encode()`가 청크를 다시 나누지 않게 한다.
 */
export async function encodeAudio(
  codec: Encodable,
  options: Omit<SessionOptions, "channels"> & {
    pcm: readonly Float32Array[];
    signal?: AbortSignal;
    onProgress?: (encodedFrames: number) => void;
  },
): Promise<EncodedAudio> {
  const { pcm, signal, onProgress, ...sessionOptions } = options;
  const channels = pcm.length;
  if (channels !== 1 && channels !== 2) {
    throw new EncoderError(
      "invalid-pcm",
      `Invalid PCM channel count: ${channels}. Expected 1 or 2 channels.`,
    );
  }
  const frames = getFrameCount(pcm, channels);
  throwIfAborted(signal);

  const session = await codec.createSession({ ...sessionOptions, channels } as never);
  // 신호가 있을 때만 양보한다. 신호가 없으면 취소를 관찰할 방법이 없어 양보가 비용뿐이다.
  const yielder = signal ? createYielder() : undefined;
  try {
    const chunks: EncodedBytes[] = [];
    let sliceStart = performance.now();
    for (let offset = 0; offset < frames; offset += maxPcmBlockFrames) {
      if (signal) {
        throwIfAborted(signal);
        if (performance.now() - sliceStart >= yieldIntervalMs) {
          await yielder!.yield();
          throwIfAborted(signal);
          sliceStart = performance.now();
        }
      }
      const end = Math.min(offset + maxPcmBlockFrames, frames);
      const chunk = session.encode(pcm.map((channel) => channel.subarray(offset, end)));
      if (chunk.byteLength) chunks.push(chunk);
      onProgress?.(end);
    }
    if (signal?.aborted) throw abortedError(signal);
    const { tail, patches } = session.finish();
    if (tail.byteLength) chunks.push(tail);

    // 청크는 WASM 메모리에서 복사한 것이라 제자리에서 고쳐도 된다. 패치를 먼저 적용하고 이어 붙인다.
    // 청크가 하나면 concatBytes가 그 청크를 그대로 돌려준다.
    applyPatches(chunks, patches);
    const bytes = concatBytes(chunks);
    return {
      bytes,
      mimeType: session.mimeType,
      mimeTypeWithCodecs: session.mimeTypeWithCodecs,
      extension: session.extension,
    };
  } finally {
    yielder?.close();
    session.dispose();
  }
}
