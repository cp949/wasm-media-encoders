// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
import { codecs } from "../generated/codec-info";
import { layouts } from "../generated/layouts";
import { readDefaultWasm } from "./default-wasm";
import { vorbisOptions } from "./vorbis-options";
import type { CodecDefinition } from "../wasm/params";
import type { VorbisOptions } from "./vorbis-options";

/** vorbis 코덱 정의. 이 파일을 import한 번들에만 vorbis.wasm 경로가 들어간다. */
export const vorbisCodec: CodecDefinition<VorbisOptions> = {
  info: codecs.vorbis,
  layout: layouts.vorbis,
  serialize: vorbisOptions.serialize,
  loadDefaultWasm: () => readDefaultWasm(new URL("../../wasm/vorbis.wasm", import.meta.url)),
};
