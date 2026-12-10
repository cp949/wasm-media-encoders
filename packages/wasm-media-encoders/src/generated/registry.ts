// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.

import { makeLoadCodec } from "../codec-entry";
import { flacCodec } from "../codecs/flac";
import { mp3Codec } from "../codecs/mp3";
import { opusCodec } from "../codecs/opus";
import { vorbisCodec } from "../codecs/vorbis";
import type { FlacOptions } from "../codecs/flac-options";
import type { Mp3Options } from "../codecs/mp3-options";
import type { OpusOptions } from "../codecs/opus-options";
import type { VorbisOptions } from "../codecs/vorbis-options";

/** 코덱 이름별 코덱 옵션 타입. */
export interface CodecOptionsMap {
  flac: FlacOptions;
  mp3: Mp3Options;
  opus: OpusOptions;
  vorbis: VorbisOptions;
}

/**
 * 코덱 이름별 `loadCodec`. 이 파일을 import한 번들에는 모든 코덱의 WASM 경로가 들어간다.
 * `serveEncoder()`에 그대로 넘길 수 있다.
 */
export const loaders = {
  flac: makeLoadCodec(flacCodec),
  mp3: makeLoadCodec(mp3Codec),
  opus: makeLoadCodec(opusCodec),
  vorbis: makeLoadCodec(vorbisCodec),
} as const;
