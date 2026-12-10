import { EncoderError } from "./errors";
import type { OutputPatch } from "./types";

/**
 * 세션 출력에 패치를 반환된 순서대로 제자리에서 적용한다. `output`은 이어 붙인 한 버퍼이거나
 * `encode()`와 `finish().tail`이 반환한 순서 그대로의 청크 목록이다.
 * 길이를 바꾸지 않는다. 범위(청크 길이의 합)를 벗어난 패치가 하나라도 있으면 아무것도 쓰지 않고
 * `invalid-patch`로 던진다.
 *
 * 청크 목록을 받는 이유는 패치가 청크 경계에 걸칠 수 있고, `encode()`가 버퍼링 중에 빈 청크를
 * 반환하면 패치가 첫 청크가 아닌 뒤쪽 청크에 있을 수 있어서다(예: 첫 `encode()`에 빈 PCM을 넘긴
 * MP3의 offset 0 태그 패치는 뒤쪽 청크에 있고, `finish()`만 부르면 `tail`에 있다). 소비자가 위치를 직접 청크로 나누면 틀리기 쉽다.
 */
export function applyPatches(
  output: Uint8Array | readonly Uint8Array[],
  patches: readonly OutputPatch[],
): void {
  // isView는 Buffer와 다른 realm의 Uint8Array도 한 버퍼로 판별한다. 그 밖(빈 배열 포함)은 목록이다.
  const chunks: readonly Uint8Array[] = ArrayBuffer.isView(output) ? [output] : output;
  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.byteLength;

  for (const { offset, bytes } of patches) {
    if (!Number.isInteger(offset) || offset < 0 || offset + bytes.byteLength > totalLength) {
      throw new EncoderError(
        "invalid-patch",
        `Patch out of range: offset ${offset}, length ${bytes.byteLength}, output length ${totalLength}`,
      );
    }
  }
  for (const { offset, bytes } of patches) {
    writeAcross(chunks, offset, bytes);
  }
}

/** 이어 붙인 출력 기준 `offset`부터 `bytes`를 쓴다. 범위는 호출 전에 검사했다. */
function writeAcross(chunks: readonly Uint8Array[], offset: number, bytes: Uint8Array): void {
  let chunkStart = 0;
  let written = 0;
  for (const chunk of chunks) {
    const chunkEnd = chunkStart + chunk.byteLength;
    // 길이 0인 청크는 chunkEnd가 chunkStart와 같아 이 조건이 거짓이라 건너뛴다.
    if (written < bytes.byteLength && offset + written < chunkEnd) {
      const at = offset + written - chunkStart;
      const count = Math.min(bytes.byteLength - written, chunk.byteLength - at);
      chunk.set(bytes.subarray(written, written + count), at);
      written += count;
    }
    if (written === bytes.byteLength) return;
    chunkStart = chunkEnd;
  }
}
