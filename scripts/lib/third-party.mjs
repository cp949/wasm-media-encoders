/**
 * `*.wasm`에 정적으로 들어가는 제3자 코드와 그 라이선스 원문 위치.
 * `packages/wasm-media-encoders/THIRD-PARTY-LICENSES`는 이 파일의 `licenseFiles` 원문을 그대로 담아야 하며,
 * `check-package.mjs`가 어긋남을 검사한다. 서브모듈을 올리거나 코덱을 추가하면 이 목록과 고지 파일을 함께 고친다.
 *
 * - name, version: 고지 파일의 제목과 같다.
 * - wasmFiles: 이 코드가 들어가는 패키지 `wasm/` 아래 파일이다. `scripts/lib/codecs.mjs`의 wasmFile과 맞아야 한다.
 * - licenseFiles: 저장소 루트 기준 라이선스 원문 경로다.
 */
const wasmDir = "packages/wasm-media-encoders/src/wasm";

export const thirdParty = [
  {
    name: "LAME",
    version: "arseneyr/lame 98db548 (LAME 3.100 기반)",
    wasmFiles: ["mp3.wasm"],
    licenseFiles: [`${wasmDir}/lame/lame-src/COPYING`],
  },
  {
    name: "libogg",
    version: "1.3.6",
    wasmFiles: ["vorbis.wasm", "opus.wasm"],
    licenseFiles: [`${wasmDir}/vorbis/ogg-src/COPYING`],
  },
  {
    name: "libvorbis",
    version: "1.3.7",
    wasmFiles: ["vorbis.wasm"],
    licenseFiles: [`${wasmDir}/vorbis/vorbis-src/COPYING`],
  },
  {
    name: "libopus",
    version: "1.6.1",
    wasmFiles: ["opus.wasm"],
    licenseFiles: [`${wasmDir}/opus/opus-src/COPYING`],
  },
  {
    name: "SpeexDSP",
    version: "SpeexDSP-1.2.1",
    wasmFiles: ["opus.wasm"],
    licenseFiles: [`${wasmDir}/opus/speexdsp-src/COPYING`],
  },
  {
    name: "libFLAC",
    version: "1.5.0",
    wasmFiles: ["flac.wasm"],
    licenseFiles: [`${wasmDir}/flac/flac-src/COPYING.Xiph`],
  },
];
