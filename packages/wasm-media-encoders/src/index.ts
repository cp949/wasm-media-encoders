import { loaders } from "./generated/registry";
import { EncoderError } from "./errors";
import type { CodecName } from "./generated/codec-info";
import type { CodecOptionsMap } from "./generated/registry";
import type { LoadedCodec, LoadOptions } from "./types";

/**
 * 코덱을 불러온다. WASM을 가져와 컴파일하고 ABI·코덱·파라미터 배치를 검사한다.
 * 반환한 핸들로 세션을 여러 번 만들 수 있으므로 한 번만 부른다. 이 entry는 모든 코덱의 WASM 경로를
 * 포함한다. 코덱 하나만 쓰면 `@cp949/wasm-media-encoders/mp3` 같은 코덱별 entry를 import한다.
 */
export function loadCodec<Name extends CodecName>(
  name: Name,
  options?: LoadOptions,
): Promise<LoadedCodec<CodecOptionsMap[Name]>> {
  // 타입 밖의 코덱 이름은 JS 호출자에게서만 들어온다. Object.hasOwn은 Chrome 93부터라 쓰지 않는다.
  if (!Object.prototype.hasOwnProperty.call(loaders, name)) {
    return Promise.reject(new EncoderError("unsupported-codec", `Unsupported codec: ${name}`));
  }
  return loaders[name](options) as Promise<LoadedCodec<CodecOptionsMap[Name]>>;
}

export { codecs } from "./generated/codec-info";
export { loaders } from "./generated/registry";
export type { CodecName } from "./generated/codec-info";
export type { CodecOptionsMap } from "./generated/registry";
export { applyPatches } from "./patches";
export { EncoderError } from "./errors";
export type { ErrorCode, EncoderErrorOptions } from "./errors";
export type * from "./types";
export type { Mp3Options, Mp3RateControl } from "./codecs/mp3-options";
export type { FlacOptions } from "./codecs/flac-options";
export type { OpusOptions } from "./codecs/opus-options";
export type { VorbisOptions } from "./codecs/vorbis-options";
export type { OggOptions } from "./codecs/ogg-options";
export { encodeWav } from "./wav";
export type { EncodeWavOptions } from "./wav";
