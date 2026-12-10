import type { EncodedBytes, EncoderSession, OutputPatch, SessionOptions } from "../types";

/**
 * 세션을 열어 PCM을 `writeFrames` 프레임씩 `encode()`하고 `finish()`한 결과를 돌려준다.
 * `chunks`는 `encode()` 반환값을 호출 순서대로 담고 마지막에 `finish().tail`이 붙는다(빈 청크 포함).
 * 패치는 적용하기 전이다. 호출자가 적용 전후를 따로 검사할 수 있다. 세션은 항상 해제한다.
 * 채널 수는 `pcm.length`(1 또는 2)로 정한다.
 */
export async function encodeChunks<Options extends SessionOptions>(
  codec: { createSession(options: Options): Promise<EncoderSession> },
  pcm: readonly Float32Array[],
  options: Omit<Options, "channels">,
  writeFrames = Infinity,
): Promise<{ chunks: EncodedBytes[]; patches: readonly OutputPatch[] }> {
  const session = await codec.createSession({
    ...options,
    channels: pcm.length === 1 ? 1 : 2,
  } as Options);
  try {
    const chunks: EncodedBytes[] = [];
    for (let offset = 0; offset < pcm[0].length; offset += writeFrames) {
      chunks.push(
        session.encode(pcm.map((channel) => channel.subarray(offset, offset + writeFrames))),
      );
    }
    const { tail, patches } = session.finish();
    chunks.push(tail);
    return { chunks, patches };
  } finally {
    session.dispose();
  }
}
