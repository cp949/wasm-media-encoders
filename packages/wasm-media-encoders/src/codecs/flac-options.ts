import { EncoderError } from "../errors";
import { layouts } from "../generated/layouts";
import { commonParams, writeParams, type CodecOptionsModule } from "../wasm/params";

export interface FlacOptions {
  /** 정수 샘플의 비트 깊이. 생략하면 16이다. */
  bitDepth?: 16 | 24;
  /** 0(가장 빠름)~8(가장 작음). 생략하면 5다. */
  compressionLevel?: number;
}

// FLAC 형식이 표현하는 샘플레이트 상한(FLAC__MAX_SAMPLE_RATE).
const maxSampleRate = 655350;
const defaultCompressionLevel = 5;

export const flacOptions: CodecOptionsModule<FlacOptions> = {
  serialize(options) {
    const common = commonParams(options);
    if (common.sampleRate > maxSampleRate) {
      throw new EncoderError(
        "invalid-option",
        `Invalid sample rate for FLAC: ${common.sampleRate}. Expected at most ${maxSampleRate}.`,
      );
    }
    const bitDepth = options.bitDepth ?? 16;
    // 타입 밖의 값은 JS 호출자에게서만 들어온다.
    if (bitDepth !== 16 && bitDepth !== 24) {
      throw new EncoderError("invalid-option", `Invalid FLAC bit depth: ${bitDepth}`);
    }
    const compressionLevel = options.compressionLevel ?? defaultCompressionLevel;
    if (!Number.isInteger(compressionLevel) || compressionLevel < 0 || compressionLevel > 8) {
      throw new EncoderError(
        "invalid-option",
        `Invalid FLAC compression level: ${compressionLevel}`,
      );
    }
    return writeParams(layouts.flac, { ...common, bitsPerSample: bitDepth, compressionLevel });
  },
};
