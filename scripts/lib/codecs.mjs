import { readFileSync } from "node:fs";
import { join } from "node:path";

const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../packages/wasm-media-encoders/codecs.json"), "utf8"),
);

// 검증이 쓰는 입력 샘플레이트. 코덱이 지원하는 값이어야 한다. Opus는 8/12/16/24/48 kHz를 직접 받는다.
const sampleRates = { opus: 48000 };

/**
 * 검증 스크립트가 공유하는 코덱 목록. 코덱 사실은 `packages/wasm-media-encoders/codecs.json`이 원본이고,
 * 이 파일은 그 값을 읽기만 한다. 코덱을 추가하면 `codecs.json`에 항목을 더하고 `pnpm gen:codecs`를 실행한다.
 *
 * - name: `loadCodec`의 코덱 이름이자 WASM의 `codec_id()` 반환값, entry 하위 경로(`@cp949/wasm-media-encoders/<name>`)다.
 * - extension, mimeType, mimeTypeWithCodecs: 코덱 메타데이터다.
 * - wasmFile: 패키지 `wasm/` 아래 파일명이다(`<name>.wasm`).
 * - sampleRate: 검증이 쓰는 입력 샘플레이트다.
 */
export const codecs = Object.entries(manifest.codecs).map(([name, info]) => ({
  name,
  extension: info.extension,
  mimeType: info.mimeType,
  mimeTypeWithCodecs: info.mimeTypeWithCodecs,
  wasmFile: `${name}.wasm`,
  sampleRate: sampleRates[name] ?? 44100,
}));
