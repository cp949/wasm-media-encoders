// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
import { codecs } from "../generated/codec-info";
import { layouts } from "../generated/layouts";
import { readDefaultWasm } from "./default-wasm";
import { mp3Options } from "./mp3-options";
import type { CodecDefinition } from "../wasm/params";
import type { Mp3Options } from "./mp3-options";

/** mp3 코덱 정의. 이 파일을 import한 번들에만 mp3.wasm 경로가 들어간다. */
export const mp3Codec: CodecDefinition<Mp3Options> = {
  info: codecs.mp3,
  layout: layouts.mp3,
  serialize: mp3Options.serialize,
  loadDefaultWasm: () => readDefaultWasm(new URL("../../wasm/mp3.wasm", import.meta.url)),
};
