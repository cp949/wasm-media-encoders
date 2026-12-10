// 메타데이터만 내보낸다. 코덱 정의와 WASM 경로를 import하지 않으므로, 이 entry만 쓰는 메인 스레드
// 번들(Worker를 쓰는 앱의 UI 쪽 등)에는 WASM이 들어가지 않는다.
export { codecs } from "../generated/codec-info";
export type { CodecName } from "../generated/codec-info";
export type { AudioFormat, CodecInfo } from "../types";
