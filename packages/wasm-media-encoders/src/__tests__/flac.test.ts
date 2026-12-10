import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { applyPatches, loadCodec } from "../entries/flac";
import { encodeChunks } from "./encodeChunks";
import { expectFile } from "./fileMatcher";

// 코덱은 한 번만 불러오고 세션만 새로 만든다.
const codec = await loadCodec();

// 빌드(Makefile)와 이 테스트가 함께 쓰는 vendor 문자열의 고정값.
const vendorVersions = JSON.parse(
  readFileSync(new URL("../../vendor-versions.json", import.meta.url), "utf8"),
) as { flac: { vendorString: string } };

function tone(frames: number, channels: number, sampleRate: number) {
  return Array.from({ length: channels }, (_, channel) =>
    Float32Array.from(
      { length: frames },
      (_, frame) =>
        0.3 * Math.sin((2 * Math.PI * (channel === 0 ? 440 : 660) * frame) / sampleRate),
    ),
  );
}

// 패치를 적용하기 전의 출력과 세션이 낸 패치를 함께 돌려준다.
async function run(
  pcm: readonly Float32Array[],
  sampleRate: number,
  options: { bitDepth?: 16 | 24; compressionLevel?: number; patchable?: boolean } = {},
  writeFrames = Infinity,
) {
  const { chunks, patches } = await encodeChunks(
    codec,
    pcm,
    { sampleRate, ...options },
    writeFrames,
  );
  return { raw: Buffer.concat(chunks), patches };
}

// 패치를 적용한 완성된 출력.
async function encode(...args: Parameters<typeof run>) {
  const { raw, patches } = await run(...args);
  applyPatches(raw, patches);
  return raw;
}

// FLAC STREAMINFO의 MD5는 정수화한 샘플을 채널 교차, 리틀 엔디언, 샘플당 ceil(비트 깊이/8)바이트로 늘어놓은 값이다.
// 정수화 규칙은 flac_enc.c의 to_int와 같다(범위 제한, NaN은 0, 0.5는 0에서 먼 쪽으로 반올림).
function expectedMd5(pcm: readonly Float32Array[], bitDepth: number) {
  const scale = 2 ** (bitDepth - 1);
  const width = bitDepth / 8;
  const frames = pcm[0].length;
  const bytes = Buffer.alloc(frames * pcm.length * width);
  let at = 0;
  for (let frame = 0; frame < frames; frame++) {
    for (const channel of pcm) {
      const x = channel[frame];
      let v = Number.isNaN(x) ? 0 : Math.fround(x * scale);
      v = Math.min(Math.max(v, -scale), scale - 1);
      bytes.writeIntLE(Math.trunc(Math.fround(v >= 0 ? v + 0.5 : v - 0.5)), at, width);
      at += width;
    }
  }
  return createHash("md5").update(bytes).digest("hex");
}

// "fLaC" 뒤 첫 블록(STREAMINFO)의 필드를 읽는다.
function streamInfo(bytes: Uint8Array) {
  expect(Buffer.from(bytes.subarray(0, 4)).toString("latin1")).toBe("fLaC");
  // 블록 헤더 1바이트(마지막 블록 비트 + 종류 0) + 길이 3바이트(34).
  expect(bytes[4] & 0x7f).toBe(0);
  expect((bytes[5] << 16) | (bytes[6] << 8) | bytes[7]).toBe(34);
  const field = bytes.subarray(8, 8 + 34);
  const packed =
    (BigInt(field[10]) << 56n) |
    (BigInt(field[11]) << 48n) |
    (BigInt(field[12]) << 40n) |
    (BigInt(field[13]) << 32n) |
    (BigInt(field[14]) << 24n) |
    (BigInt(field[15]) << 16n) |
    (BigInt(field[16]) << 8n) |
    BigInt(field[17]);
  return {
    sampleRate: Number(packed >> 44n),
    channels: Number((packed >> 41n) & 7n) + 1,
    bitDepth: Number((packed >> 36n) & 31n) + 1,
    totalSamples: packed & 0xfffffffffn,
    md5: Buffer.from(field.subarray(18, 34)).toString("hex"),
  };
}

describe("FLAC 출력 구조", () => {
  test.each([
    [1, 44100, 16],
    [2, 48000, 24],
    [2, 8000, 16],
    [1, 655350, 16],
  ] as const)(
    "%s채널 %s Hz %s비트의 STREAMINFO가 입력 설정과 일치한다",
    async (channels, rate, bitDepth) => {
      const pcm = tone(10000, channels, rate);
      const output = await encode(pcm, rate, { bitDepth });
      expect(streamInfo(output)).toEqual({
        sampleRate: rate,
        channels,
        bitDepth,
        totalSamples: 10000n,
        md5: expectedMd5(pcm, bitDepth),
      });
    },
  );

  test("패치를 적용하지 않은 출력은 총 샘플 수와 MD5가 0(알 수 없음)이다", async () => {
    const { raw } = await run(tone(10000, 2, 44100), 44100);
    expect(streamInfo(raw)).toMatchObject({
      totalSamples: 0n,
      md5: "00000000000000000000000000000000",
    });
  });

  test("patchable:false는 패치가 없고 STREAMINFO의 총 샘플 수와 MD5가 0이다", async () => {
    const pcm = tone(10000, 2, 44100);
    const streaming = await run(pcm, 44100, { patchable: false });
    expect(streaming.patches).toEqual([]);
    expect(streamInfo(streaming.raw)).toMatchObject({
      sampleRate: 44100,
      totalSamples: 0n,
      md5: "00000000000000000000000000000000",
    });
    // 오디오 프레임은 패치 가능한 출력과 같고, 패치를 적용하기 전의 헤더도 같다.
    const patchable = await run(pcm, 44100);
    expect(streaming.raw.equals(patchable.raw)).toBe(true);
  });

  test("patchable:false는 같은 입력에서 MD5를 계산하지 않는 만큼 출력 바이트가 변하지 않는다", async () => {
    const pcm = tone(30000, 1, 48000);
    const [a, b] = [
      await run(pcm, 48000, { patchable: false }),
      await run(pcm, 48000, { patchable: false }, 4096),
    ];
    expect(a).toEqual(b);
  });

  test("패치는 모두 STREAMINFO 데이터 구간(바이트 8~41) 안에 있다", async () => {
    const { patches } = await run(tone(10000, 2, 44100), 44100);
    // libFLAC finish()가 MD5, 총 샘플 수, 최소·최대 프레임 크기를 차례로 고쳐 쓴다.
    expect(patches).toHaveLength(3);
    for (const { offset, bytes } of patches) {
      expect(offset).toBeGreaterThanOrEqual(8);
      expect(offset + bytes.length).toBeLessThanOrEqual(8 + 34);
    }
  });

  test("최소·최대 프레임 크기가 실제 프레임 크기를 반영한다", async () => {
    const output = await encode(tone(30000, 2, 44100), 44100);
    const field = output.subarray(8, 8 + 34);
    const minFrame = (field[4] << 16) | (field[5] << 8) | field[6];
    const maxFrame = (field[7] << 16) | (field[8] << 8) | field[9];
    expect(minFrame).toBeGreaterThan(0);
    expect(maxFrame).toBeGreaterThanOrEqual(minFrame);
  });

  test("입력 없이 종료해도 헤더만 있는 유효한 스트림을 만든다", async () => {
    const session = await codec.createSession({ channels: 1, sampleRate: 44100 });
    const { tail, patches } = session.finish();
    const output = Buffer.from(tail);
    applyPatches(output, patches);
    session.dispose();
    expect(streamInfo(output)).toMatchObject({ sampleRate: 44100, totalSamples: 0n });
  });

  test("쓰기 단위를 나눠도 출력이 같다", async () => {
    const pcm = tone(30000, 2, 44100);
    const whole = await run(pcm, 44100);
    for (const writeFrames of [1, 4095, 4096, 4097, 9999]) {
      // 패치는 이미 내보낸 출력의 절대 위치라서 쓰기 단위와 무관해야 한다.
      expect(await run(pcm, 44100, {}, writeFrames), `${writeFrames}프레임`).toEqual(whole);
    }
  });

  test("압축 수준이 높을수록 출력이 작거나 같다", async () => {
    const pcm = tone(48000, 2, 44100);
    const fast = await encode(pcm, 44100, { compressionLevel: 0 });
    const small = await encode(pcm, 44100, { compressionLevel: 8 });
    expect(small.length).toBeLessThan(fast.length);
  });

  test("범위를 넘는 값과 NaN도 오류 없이 인코딩한다", async () => {
    const pcm = [Float32Array.of(2, -2, NaN, Infinity, -Infinity, 0.5, -0.5)];
    expect((await encode(pcm, 44100)).length).toBeGreaterThan(42);
  });
});

describe("FLAC 입력 검증", () => {
  test.each([655351, 1e9])(
    "FLAC이 표현하지 못하는 샘플레이트 %s를 세션 인스턴스를 만들기 전에 거부한다",
    async (sampleRate) => {
      await expect(codec.createSession({ channels: 1, sampleRate })).rejects.toMatchObject({
        code: "invalid-option",
        message: expect.stringContaining(`Invalid sample rate for FLAC: ${sampleRate}`),
      });
      expect(fetchMock.mock.calls).toHaveLength(0);
    },
  );

  test.each([8, 20, 0, NaN])("지원하지 않는 비트 깊이 %s를 거부한다", async (bitDepth) => {
    await expect(
      codec.createSession({ channels: 1, sampleRate: 44100, bitDepth: bitDepth as 16 }),
    ).rejects.toMatchObject({
      code: "invalid-option",
      message: expect.stringContaining(`Invalid FLAC bit depth: ${bitDepth}`),
    });
  });

  test.each([-1, 9, 2.5, NaN])(
    "유효하지 않은 압축 수준 %s를 거부한다",
    async (compressionLevel) => {
      await expect(
        codec.createSession({ channels: 1, sampleRate: 44100, compressionLevel }),
      ).rejects.toMatchObject({
        code: "invalid-option",
        message: expect.stringContaining("Invalid FLAC compression level"),
      });
    },
  );
});

describe("FLAC 스냅샷", () => {
  test("VORBIS_COMMENT의 vendor 문자열이 vendor-versions.json의 고정값과 같다", async () => {
    // libFLAC의 CMake가 git 태그로 vendor를 정하면 서브모듈을 얕게 받은 환경(CI)에서 이 문자열과 스냅샷이 어긋난다.
    const output = await encode(tone(4410, 1, 44100), 44100);
    // "fLaC" 뒤의 메타데이터 블록을 순회해 VORBIS_COMMENT(종류 4)를 찾는다.
    let offset = 4;
    let vendor: string | undefined;
    for (let last = false; !last && offset + 4 <= output.length;) {
      last = (output[offset] & 0x80) !== 0;
      const type = output[offset] & 0x7f;
      const length = (output[offset + 1] << 16) | (output[offset + 2] << 8) | output[offset + 3];
      const data = offset + 4;
      if (type === 4) {
        const vendorLength = output.readUInt32LE(data);
        vendor = output.subarray(data + 4, data + 4 + vendorLength).toString("utf8");
      }
      offset = data + length;
    }
    expect(
      vendor,
      "VORBIS_COMMENT가 없거나 vendor 문자열이 다르면 Makefile의 git 차단(-DHAVE_GIT=OFF)이나 vendor-versions.json을 확인한다",
    ).toBe(vendorVersions.flac.vendorString);
  });

  test("스테레오 44.1 kHz 16비트 출력이 스냅샷과 일치한다", async () => {
    expectFile(await encode(tone(44100, 2, 44100), 44100), "test_flac_stereo.flac");
  });

  test("모노 48 kHz 24비트 출력이 스냅샷과 일치한다", async () => {
    expectFile(
      await encode(tone(48000, 1, 48000), 48000, { bitDepth: 24 }),
      "test_flac_mono_24bit.flac",
    );
  });
});
