import { readFile } from "node:fs/promises";

export async function readStereoPcm16(path: string) {
  const wav = await readFile(path);
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("RIFF WAV fixture가 필요합니다.");
  }

  let sampleRate = 0;
  let data: Buffer | undefined;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > wav.length) throw new Error("WAV 청크가 잘렸습니다.");
    if (id === "fmt ") {
      if (
        size < 16 ||
        wav.readUInt16LE(start) !== 1 ||
        wav.readUInt16LE(start + 2) !== 2 ||
        wav.readUInt16LE(start + 14) !== 16
      ) {
        throw new Error("스테레오 PCM16 fixture가 필요합니다.");
      }
      sampleRate = wav.readUInt32LE(start + 4);
    }
    if (id === "data") data = wav.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (!sampleRate || !data?.length || data.length % 4 !== 0) {
    throw new Error("WAV fixture의 PCM 데이터가 올바르지 않습니다.");
  }

  const left = new Float32Array(data.length / 4);
  const right = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) {
    left[i] = data.readInt16LE(i * 4) / 32768;
    right[i] = data.readInt16LE(i * 4 + 2) / 32768;
  }
  return [[left, right], { channels: 2, sampleRate }] as const;
}
