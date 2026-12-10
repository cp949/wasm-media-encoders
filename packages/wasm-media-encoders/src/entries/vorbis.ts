// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
import { makeCodecEntry } from "../codec-entry";
import { vorbisCodec } from "../codecs/vorbis";

export const { loadCodec, codec } = makeCodecEntry(vorbisCodec);
export { applyPatches } from "../patches";
export { EncoderError } from "../errors";
export type * from "../types";
export type * from "../codecs/vorbis-options";
