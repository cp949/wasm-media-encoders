import { expect, test } from "vitest";
import { encodeWav } from "../wav";

test("빈 PCM에는 크기가 맞는 WAV 헤더를 반환한다", async () => {
  const result = await encodeWav({ sampleRate: 48000, pcm: [new Float32Array()] });
  expect(result).toMatchObject({ mimeType: "audio/wav", extension: "wav" });
  const header = new DataView(result.bytes.buffer);
  expect(result.bytes.length).toBe(44);
  expect(header.getUint32(4, true)).toBe(36);
  expect(header.getUint32(40, true)).toBe(0);
});

test("비정상 WAV 입력을 오류 코드로 구분한다", async () => {
  const pcm = [new Float32Array(1), new Float32Array(2)];
  await expect(encodeWav({ sampleRate: 48000, pcm })).rejects.toMatchObject({
    code: "invalid-pcm",
  });
  await expect(encodeWav({ sampleRate: 2 ** 30, pcm: [pcm[0], pcm[0]] })).rejects.toMatchObject({
    code: "invalid-option",
  });
});

test("진행률 콜백에서 취소하면 WAV를 반환하지 않는다", async () => {
  const controller = new AbortController();
  await expect(
    encodeWav({
      pcm: [new Float32Array(50000)],
      sampleRate: 48000,
      signal: controller.signal,
      onProgress: () => controller.abort(),
    }),
  ).rejects.toMatchObject({ code: "aborted" });
});
