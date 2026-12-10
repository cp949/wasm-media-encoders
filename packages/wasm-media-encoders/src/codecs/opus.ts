// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
import { codecs } from "../generated/codec-info";
import { layouts } from "../generated/layouts";
import { readDefaultWasm } from "./default-wasm";
import { opusOptions } from "./opus-options";
import type { CodecDefinition } from "../wasm/params";
import type { OpusOptions } from "./opus-options";

/** opus 코덱 정의. 이 파일을 import한 번들에만 opus.wasm 경로가 들어간다. */
export const opusCodec: CodecDefinition<OpusOptions> = {
  info: codecs.opus,
  layout: layouts.opus,
  serialize: opusOptions.serialize,
  loadDefaultWasm: () => readDefaultWasm(new URL("../../wasm/opus.wasm", import.meta.url)),
};
