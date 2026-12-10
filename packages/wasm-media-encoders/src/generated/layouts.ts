// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.

/** `COMMON_PARAMS.flags`의 비트. */
export const commonFlags = { noPatches: 1 } as const;

/** 코덱별 C `PARAMS` 구조체의 배치. 필드는 little-endian이고 패딩이 없다. */
export const layouts = {
  flac: {
    size: 20,
    schema: 0xaa45a4dd,
    fields: {
      channelCount: { offset: 0, type: "u32" },
      sampleRate: { offset: 4, type: "u32" },
      flags: { offset: 8, type: "u32" },
      bitsPerSample: { offset: 12, type: "u32" },
      compressionLevel: { offset: 16, type: "u32" },
    },
  },
  mp3: {
    size: 24,
    schema: 0xd20ad0a9,
    fields: {
      channelCount: { offset: 0, type: "u32" },
      sampleRate: { offset: 4, type: "u32" },
      flags: { offset: 8, type: "u32" },
      bitrate: { offset: 12, type: "u32" },
      vbrQuality: { offset: 16, type: "f32" },
      outSampleRate: { offset: 20, type: "u32" },
    },
  },
  opus: {
    size: 36,
    schema: 0x827cbd64,
    fields: {
      channelCount: { offset: 0, type: "u32" },
      sampleRate: { offset: 4, type: "u32" },
      flags: { offset: 8, type: "u32" },
      bitrate: { offset: 12, type: "u32" },
      application: { offset: 16, type: "u32" },
      serialNo: { offset: 20, type: "i32" },
      complexity: { offset: 24, type: "u32" },
      bitrateMode: { offset: 28, type: "u32" },
      signal: { offset: 32, type: "u32" },
    },
  },
  vorbis: {
    size: 20,
    schema: 0xaceab786,
    fields: {
      channelCount: { offset: 0, type: "u32" },
      sampleRate: { offset: 4, type: "u32" },
      flags: { offset: 8, type: "u32" },
      vbrQuality: { offset: 12, type: "f32" },
      serialNo: { offset: 16, type: "i32" },
    },
  },
} as const;

/** 값 집합이 있는 필드의 이름별 숫자 값. C 열거형과 같다. */
export const enums = {
  opus: {
    application: { audio: 0, voip: 1 },
    bitrateMode: { cvbr: 0, vbr: 1, cbr: 2 },
    signal: { auto: 0, voice: 1, music: 2 },
  },
} as const;

/** `opus`의 `application` 값 이름. */
export type OpusApplication = "audio" | "voip";

/** `opus`의 `bitrateMode` 값 이름. */
export type OpusBitrateMode = "cvbr" | "vbr" | "cbr";

/** `opus`의 `signal` 값 이름. */
export type OpusSignal = "auto" | "voice" | "music";
