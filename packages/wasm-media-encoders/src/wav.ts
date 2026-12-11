import { encodeAudio } from "./encode-audio";
import { EncoderError } from "./errors";
import type { AudioFormat, EncodeAudioOptions, EncodedAudio } from "./types";

export type EncodeWavOptions = Omit<EncodeAudioOptions<object>, "patchable">;

const format: AudioFormat = {
  mimeType: "audio/wav",
  mimeTypeWithCodecs: "audio/wav",
  extension: "wav",
};
const headerSize = 44;
const uint32Max = 0xffffffff;
const empty = new Uint8Array();

/** 모노 또는 스테레오 PCM 전체를 16비트 RIFF/WAVE 파일로 저장한다. */
export async function encodeWav(options: EncodeWavOptions): Promise<EncodedAudio> {
  const { pcm, sampleRate } = options;
  for (const channel of pcm) {
    if (
      !ArrayBuffer.isView(channel) ||
      Object.prototype.toString.call(channel) !== "[object Float32Array]"
    ) {
      throw new EncoderError("invalid-pcm", "WAV PCM channels must be Float32Array instances");
    }
  }

  return encodeAudio(
    {
      async createSession() {
        const channels = pcm.length;
        const blockAlign = channels * 2;
        const byteRate = sampleRate * blockAlign;
        if (!Number.isInteger(sampleRate) || sampleRate < 1 || byteRate > uint32Max) {
          throw new EncoderError("invalid-option", `Invalid WAV sample rate: ${sampleRate}`);
        }
        const dataSize = blockAlign * pcm[0].length;
        if (dataSize > uint32Max - (headerSize - 8)) {
          throw new EncoderError("invalid-option", "PCM exceeds the RIFF/WAVE size limit");
        }

        let bytes: Uint8Array<ArrayBuffer>;
        try {
          bytes = new Uint8Array(headerSize + dataSize);
        } catch (cause) {
          throw new EncoderError("out-of-memory", "Cannot allocate the WAV output", { cause });
        }
        const view = new DataView(bytes.buffer);
        view.setUint32(0, 0x52494646); // RIFF
        view.setUint32(4, bytes.length - 8, true);
        view.setUint32(8, 0x57415645); // WAVE
        view.setUint32(12, 0x666d7420); // fmt
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, channels, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, byteRate, true);
        view.setUint16(32, blockAlign, true);
        view.setUint16(34, 16, true);
        view.setUint32(36, 0x64617461); // data
        view.setUint32(40, dataSize, true);

        let offset = headerSize;
        return {
          ...format,
          encode(block) {
            for (let frame = 0; frame < block[0].length; frame++) {
              for (const channel of block) {
                // FLAC의 16비트 양자화와 같은 반올림 및 포화 규칙을 사용한다.
                const scaled = Math.max(-32768, Math.min(32767, channel[frame] * 32768));
                view.setInt16(offset, Math.trunc(scaled < 0 ? scaled - 0.5 : scaled + 0.5), true);
                offset += 2;
              }
            }
            return empty;
          },
          finish: () => ({ tail: bytes, patches: [] }),
          dispose() {},
        };
      },
    },
    options,
  );
}
