import type { EncodedBytes } from "./types";

/** 출력 청크를 순서대로 이어 붙인다. 청크가 하나면 복사하지 않고 그대로 반환한다. */
export function concatBytes(chunks: readonly EncodedBytes[]): EncodedBytes {
  if (chunks.length === 1) return chunks[0];
  const output = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}
