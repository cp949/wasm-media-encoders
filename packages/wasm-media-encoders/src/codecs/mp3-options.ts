import { EncoderError } from "../errors";
import { layouts } from "../generated/layouts";
import { commonParams, writeParams, type CodecOptionsModule } from "../wasm/params";

type Mp3CbrValues =
  | 8
  | 16
  | 24
  | 32
  | 40
  | 48
  | 64
  | 80
  | 96
  | 112
  | 128
  | 160
  | 192
  | 224
  | 256
  | 320;

type Mp3OutputSampleRates = 8000 | 11025 | 12000 | 16000 | 22050 | 24000 | 32000 | 44100 | 48000;

export type Mp3RateControl = { mode: "cbr"; kbps: Mp3CbrValues } | { mode: "vbr"; quality: number };

export interface Mp3Options {
  rateControl?: Mp3RateControl;
  outputSampleRate?: Mp3OutputSampleRates;
}

const cbrValues = new Set<number>([
  8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
]);
const outputSampleRates = new Set<number>([
  8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000,
]);
// rateControl을 생략하면 LAME VBR 품질 4로 인코딩한다.
const defaultVbrQuality = 4;

export const mp3Options: CodecOptionsModule<Mp3Options> = {
  serialize(options) {
    const common = commonParams(options);
    const { rateControl, outputSampleRate } = options;

    // C 래퍼는 bitrate가 0이 아니면 CBR, VBR 품질이 0 이상이면 VBR로 해석한다. 둘 중 하나만 설정한다.
    let bitrate = 0;
    let vbrQuality = defaultVbrQuality;
    switch (rateControl?.mode) {
      case undefined:
        break;
      case "cbr":
        if (!cbrValues.has(rateControl.kbps)) {
          throw new EncoderError("invalid-option", `Invalid constant bitrate: ${rateControl.kbps}`);
        }
        bitrate = rateControl.kbps;
        vbrQuality = -1;
        break;
      case "vbr":
        if (
          !Number.isFinite(rateControl.quality) ||
          rateControl.quality < 0 ||
          rateControl.quality >= 10
        ) {
          throw new EncoderError("invalid-option", `Invalid VBR quality: ${rateControl.quality}`);
        }
        vbrQuality = rateControl.quality;
        break;
      default:
        throw new EncoderError("invalid-option", "Invalid MP3 rate control mode");
    }

    if (outputSampleRate !== undefined && !outputSampleRates.has(outputSampleRate)) {
      throw new EncoderError("invalid-option", `Invalid output sample rate: ${outputSampleRate}`);
    }

    return writeParams(layouts.mp3, {
      ...common,
      bitrate,
      vbrQuality,
      outSampleRate: outputSampleRate ?? 0,
    });
  },
};
