import { resolveOggSerialNo, type OggOptions } from "./ogg-options";
import { EncoderError } from "../errors";
import { layouts } from "../generated/layouts";
import { commonParams, writeParams, type CodecOptionsModule } from "../wasm/params";

// vbrQuality를 생략하면 Vorbis 품질 3으로 인코딩한다.
const defaultVbrQuality = 3;

export interface VorbisOptions extends OggOptions {
  vbrQuality?: number;
}

export const vorbisOptions: CodecOptionsModule<VorbisOptions> = {
  serialize(options) {
    const common = commonParams(options);
    const vbrQuality = options.vbrQuality ?? defaultVbrQuality;
    if (!Number.isFinite(vbrQuality) || vbrQuality < -1 || vbrQuality > 10) {
      throw new EncoderError("invalid-option", `Invalid VBR quality: ${vbrQuality}`);
    }
    return writeParams(layouts.vorbis, {
      ...common,
      vbrQuality,
      serialNo: resolveOggSerialNo(options.oggSerialNo),
    });
  },
};
