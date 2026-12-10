import { describe, expect, test } from "vitest";
import { mp3Options, type Mp3RateControl } from "../codecs/mp3-options";
import { flacOptions } from "../codecs/flac-options";
import { opusOptions } from "../codecs/opus-options";
import { vorbisOptions } from "../codecs/vorbis-options";

const serializeMp3Params = mp3Options.serialize;
const serializeFlacParams = flacOptions.serialize;
const serializeOpusParams = opusOptions.serialize;
const serializeOggParams = vorbisOptions.serialize;

const common = { channels: 1, sampleRate: 44100 } as const;

function fields(bytes: Uint8Array<ArrayBuffer>) {
  return new DataView(bytes.buffer);
}

test("MP3 파라미터를 C 구조체 필드 순서와 little-endian으로 직렬화한다", () => {
  const params = serializeMp3Params({
    channels: 2,
    sampleRate: 44100,
    rateControl: { mode: "cbr", kbps: 128 },
    outputSampleRate: 22050,
  });

  expect(Buffer.from(params).toString("hex")).toBe(
    "0200000044ac00000000000080000000000080bf22560000",
  );
});

test("Opus 파라미터를 C 구조체 필드 순서와 little-endian으로 직렬화한다", () => {
  const params = serializeOpusParams({
    channels: 2,
    sampleRate: 48000,
    bitrate: 128000,
    application: "voip",
    oggSerialNo: -7,
  });

  // complexity, bitrateMode, signalType은 기본값(10, cvbr, auto)이다.
  expect(Buffer.from(params).toString("hex")).toBe(
    "0200000080bb00000000000000f4010001000000f9ffffff0a000000" + "00000000" + "00000000",
  );
});

test("Opus 복잡도·비트레이트 모드·신호 종류를 C 구조체 필드로 직렬화한다", () => {
  const view = fields(
    serializeOpusParams({
      channels: 1,
      sampleRate: 48000,
      oggSerialNo: 0,
      complexity: 3,
      bitrateMode: "cbr",
      signalType: "music",
    }),
  );
  expect([view.getUint32(24, true), view.getUint32(28, true), view.getUint32(32, true)]).toEqual([
    3, 2, 2,
  ]);
});

test("FLAC 파라미터를 C 구조체 필드 순서와 little-endian으로 직렬화한다", () => {
  const params = serializeFlacParams({
    channels: 2,
    sampleRate: 48000,
    bitDepth: 24,
    compressionLevel: 8,
  });

  expect(Buffer.from(params).toString("hex")).toBe(
    "0200000080bb0000" + "00000000" + "18000000" + "08000000",
  );
});

test("FLAC 기본값은 16비트와 압축 수준 5다", () => {
  const view = fields(serializeFlacParams({ channels: 1, sampleRate: 44100 }));
  expect(view.getUint32(12, true)).toBe(16);
  expect(view.getUint32(16, true)).toBe(5);
});

test("Opus 기본 비트레이트는 채널당 48000bps이고 application은 audio다", () => {
  const view = (channels: 1 | 2) =>
    fields(serializeOpusParams({ channels, sampleRate: 48000, oggSerialNo: 0 }));
  expect(view(1).getUint32(12, true)).toBe(48000);
  expect(view(2).getUint32(12, true)).toBe(96000);
  expect(view(1).getUint32(16, true)).toBe(0);
});

test("Vorbis 파라미터를 C 구조체 필드 순서와 little-endian으로 직렬화한다", () => {
  const params = serializeOggParams({
    channels: 1,
    sampleRate: 22050,
    vbrQuality: 2.5,
    oggSerialNo: -7,
  });

  expect(Buffer.from(params).toString("hex")).toBe("01000000225600000000000000002040f9ffffff");
});

describe("코덱 옵션 기본값", () => {
  test("MP3 rateControl을 생략하면 비트레이트 없이 VBR 품질 4를 쓴다", () => {
    const view = fields(serializeMp3Params(common));
    expect(view.getUint32(12, true)).toBe(0);
    expect(view.getFloat32(16, true)).toBe(4);
  });

  test("MP3 VBR을 지정하면 비트레이트 필드를 0으로 둔다", () => {
    const view = fields(
      serializeMp3Params({ ...common, rateControl: { mode: "vbr", quality: 2 } }),
    );
    expect(view.getUint32(12, true)).toBe(0);
    expect(view.getFloat32(16, true)).toBe(2);
  });

  test("Vorbis vbrQuality를 생략하면 품질 3을 쓴다", () => {
    expect(fields(serializeOggParams(common)).getFloat32(12, true)).toBe(3);
  });
});

describe("유한하지 않은 코덱 옵션 거부", () => {
  test.each([NaN, Infinity])("MP3 VBR 품질 %s를 거부한다", (quality) => {
    expect(() =>
      serializeMp3Params({ ...common, rateControl: { mode: "vbr", quality } }),
    ).toThrowError(
      expect.objectContaining({
        code: "invalid-option",
        message: `Invalid VBR quality: ${quality}`,
      }),
    );
  });

  test.each([NaN, Infinity])("MP3 CBR 비트레이트 %s를 거부한다", (kbps) => {
    const rateControl = { mode: "cbr", kbps } as unknown as Mp3RateControl;
    expect(() => serializeMp3Params({ ...common, rateControl })).toThrowError(
      expect.objectContaining({
        code: "invalid-option",
        message: `Invalid constant bitrate: ${kbps}`,
      }),
    );
  });

  test.each([NaN, Infinity, -Infinity])("Vorbis VBR 품질 %s를 거부한다", (vbrQuality) => {
    expect(() => serializeOggParams({ ...common, vbrQuality })).toThrowError(
      expect.objectContaining({
        code: "invalid-option",
        message: `Invalid VBR quality: ${vbrQuality}`,
      }),
    );
  });
});

describe("공통 헤더 검증", () => {
  test.each([
    ["MP3", serializeMp3Params],
    ["Vorbis", serializeOggParams],
  ] as const)("%s 옵션 module은 채널 수와 샘플레이트를 검증한다", (_name, serialize) => {
    expect(() => serialize({ channels: 3 as 1, sampleRate: 44100 })).toThrowError(
      expect.objectContaining({
        code: "invalid-option",
        message: expect.stringContaining("Invalid channel count: 3"),
      }),
    );
    expect(() => serialize({ channels: 1, sampleRate: 44100.5 })).toThrowError(
      expect.objectContaining({
        code: "invalid-option",
        message: expect.stringContaining("Invalid sample rate: 44100.5"),
      }),
    );
  });
});

describe("Ogg 일련번호 검증", () => {
  test.each([NaN, Infinity, 3.7, -2147483649, 2147483648])(
    "부호 있는 32비트 정수가 아닌 일련번호 %s를 거부한다",
    (oggSerialNo) => {
      expect(() => serializeOggParams({ ...common, oggSerialNo })).toThrowError(
        expect.objectContaining({
          code: "invalid-option",
          message: `Invalid Ogg serial number: ${oggSerialNo}`,
        }),
      );
    },
  );

  test.each([-2147483648, 0, 2147483647])("일련번호 %s를 그대로 직렬화한다", (oggSerialNo) => {
    expect(fields(serializeOggParams({ ...common, oggSerialNo })).getInt32(16, true)).toBe(
      oggSerialNo,
    );
  });
});

describe("공통 flags", () => {
  test.each([
    ["MP3", serializeMp3Params],
    ["FLAC", serializeFlacParams],
    ["Opus", serializeOpusParams],
    ["Vorbis", serializeOggParams],
  ] as const)(
    "%s는 patchable을 생략하면 flags 0, false면 noPatches 비트(1)를 쓴다",
    (_name, serialize) => {
      const base = { channels: 1, sampleRate: 48000, oggSerialNo: 0 } as const;
      expect(fields(serialize(base)).getUint32(8, true)).toBe(0);
      expect(fields(serialize({ ...base, patchable: true })).getUint32(8, true)).toBe(0);
      expect(fields(serialize({ ...base, patchable: false })).getUint32(8, true)).toBe(1);
    },
  );

  test("patchable이 불리언이 아니면 invalid-option으로 거부한다", () => {
    expect(() =>
      serializeMp3Params({ ...common, patchable: "no" as unknown as boolean }),
    ).toThrowError(expect.objectContaining({ code: "invalid-option" }));
  });
});
