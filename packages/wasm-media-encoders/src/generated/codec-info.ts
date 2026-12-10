// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.

/** 코덱별 메타데이터. WASM 경로를 포함하지 않아 이 파일만 import해도 번들에 WASM이 들어가지 않는다. */
export const codecs = {
  flac: {
    name: "flac",
    mimeType: "audio/flac",
    mimeTypeWithCodecs: "audio/flac",
    extension: "flac",
  },
  mp3: { name: "mp3", mimeType: "audio/mpeg", mimeTypeWithCodecs: "audio/mpeg", extension: "mp3" },
  opus: {
    name: "opus",
    mimeType: "audio/ogg",
    mimeTypeWithCodecs: 'audio/ogg; codecs="opus"',
    extension: "opus",
  },
  vorbis: {
    name: "vorbis",
    mimeType: "audio/ogg",
    mimeTypeWithCodecs: 'audio/ogg; codecs="vorbis"',
    extension: "ogg",
  },
} as const;

export type CodecName = keyof typeof codecs;
