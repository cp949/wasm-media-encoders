import { beforeAll, test, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { loadCodec } from "../entries/vorbis";
import { encodeChunks } from "./encodeChunks";
import { readStereoPcm16 } from "./wavReader";
import { expectFile } from "./fileMatcher";

// 코덱은 한 번만 불러오고 세션만 새로 만든다.
const codec = await loadCodec();

let wavData: readonly Float32Array[];
let smallWavData: readonly Float32Array[];
let sampleRate: number;

beforeAll(async () => {
  const [pcm, format] = await readStereoPcm16(fileURLToPath(new URL("test.wav", import.meta.url)));
  wavData = pcm;
  sampleRate = format.sampleRate;
  smallWavData = pcm.map((channel) => channel.subarray(0, sampleRate));
});

async function encode(pcm: readonly Float32Array[], vbrQuality?: number) {
  const { chunks } = await encodeChunks(codec, pcm, { sampleRate, oggSerialNo: 0, vbrQuality });
  return Buffer.concat(chunks);
}

test("Vorbis VBR 품질 3의 출력이 스냅샷과 일치한다", async () => {
  expectFile(await encode(smallWavData, 3), "test_vbrQuality_3.ogg");
});

test("유효하지 않은 Vorbis 품질을 거부한다", async () => {
  await expect(
    codec.createSession({ channels: 2, sampleRate, vbrQuality: 12 }),
  ).rejects.toMatchObject({
    code: "invalid-option",
  });
});

test("큰 스테레오 입력의 출력이 스냅샷과 일치한다", async () => {
  expectFile(await encode(wavData, 8), "large.ogg");
});

test("모노 입력의 출력이 스냅샷과 일치한다", async () => {
  expectFile(await encode(smallWavData.slice(0, 1)), "mono.ogg");
});
