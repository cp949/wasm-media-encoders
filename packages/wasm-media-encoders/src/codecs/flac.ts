// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
import { codecs } from "../generated/codec-info";
import { layouts } from "../generated/layouts";
import { readDefaultWasm } from "./default-wasm";
import { flacOptions } from "./flac-options";
import type { CodecDefinition } from "../wasm/params";
import type { FlacOptions } from "./flac-options";

/** flac 코덱 정의. 이 파일을 import한 번들에만 flac.wasm 경로가 들어간다. */
export const flacCodec: CodecDefinition<FlacOptions> = {
  info: codecs.flac,
  layout: layouts.flac,
  serialize: flacOptions.serialize,
  loadDefaultWasm: () => readDefaultWasm(new URL("../../wasm/flac.wasm", import.meta.url)),
};
