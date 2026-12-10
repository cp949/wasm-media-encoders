import type { WasmSource } from "../types";

/**
 * 기본 WASM 위치를 `WasmSource`로 바꾼다.
 * Node.js의 file: URL은 바이트로 읽고, 그 밖에는 URL 문자열을 그대로 돌려줘 `fetch`에 맡긴다.
 *
 * 호출자는 `new URL("../../wasm/<코덱>.wasm", import.meta.url)`를 파일 안에 직접 적어야 한다.
 * 번들러가 이 형태를 보고 WASM을 asset으로 복사하기 때문이다. 경로는 `src/codecs/`와
 * `dist/es/`에서 패키지 루트까지 깊이가 같다는 전제로 쓴다.
 */
export async function readDefaultWasm(url: URL): Promise<WasmSource> {
  if (url.protocol === "file:" && typeof process !== "undefined" && process.getBuiltinModule) {
    return process.getBuiltinModule("node:fs/promises").readFile(url);
  }
  return url.href;
}
