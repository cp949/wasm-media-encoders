// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
import { makeCodecEntry } from "../codec-entry";
import { mp3Codec } from "../codecs/mp3";

export const { loadCodec, codec } = makeCodecEntry(mp3Codec);
export { applyPatches } from "../patches";
export { EncoderError } from "../errors";
export type * from "../types";
export type * from "../codecs/mp3-options";
