import { beforeAll, describe, test, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { applyPatches, loadCodec } from "../entries/mp3";
import { encodeChunks } from "./encodeChunks";
import { readStereoPcm16 } from "./wavReader";
import { expectFile } from "./fileMatcher";

// 코덱은 한 번만 불러오고 세션만 새로 만든다.
const codec = await loadCodec();

let wavData: readonly Float32Array[];
let smallWavData: readonly Float32Array[];
let sampleRate: number;

beforeAll(async () => {
  const [pcm, format] = await readStereoPcm16(fileURLToPath(new URL("test.wav", import.meta.url)));
  wavData = pcm;
  sampleRate = format.sampleRate;
  smallWavData = pcm.map((channel) => channel.subarray(0, sampleRate));
});

// 패치를 적용하기 전의 출력과 세션이 낸 패치를 함께 돌려준다.
async function run(
  pcm: readonly Float32Array[],
  options: Omit<Parameters<typeof codec.createSession>[0], "sampleRate" | "channels"> = {},
  writeFrames = Infinity,
) {
  const { chunks, patches } = await encodeChunks(
    codec,
    pcm,
    { ...options, sampleRate },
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

// MPEG-1 Layer III 프레임을 헤더만으로 순회한다. 프레임이 끝나는 위치가 파일 끝과 맞아야 한다.
function mpeg1Frames(bytes: Uint8Array) {
  const sampleRates = [44100, 48000, 32000];
  const bitrates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const frames: { offset: number; length: number }[] = [];
  let offset = 0;
  while (offset + 4 <= bytes.length) {
    // 동기 비트 11개, MPEG-1(3), Layer III(1).
    expect(bytes[offset], `오프셋 ${offset}`).toBe(0xff);
    expect(bytes[offset + 1] & 0xfe, `오프셋 ${offset}`).toBe(0xfa);
    const rate = sampleRates[(bytes[offset + 2] >> 2) & 3];
    expect(rate, `오프셋 ${offset}`).toBeDefined();
    const length =
      Math.floor((144 * bitrates[bytes[offset + 2] >> 4] * 1000) / rate) +
      ((bytes[offset + 2] >> 1) & 1);
    frames.push({ offset, length });
    offset += length;
  }
  expect(offset).toBe(bytes.length);
  return frames;
}

test.each([
  ["vbrQuality_0", { rateControl: { mode: "vbr", quality: 0 } }],
  ["vbrQuality_5", { rateControl: { mode: "vbr", quality: 5 } }],
  ["bitrate_8", { rateControl: { mode: "cbr", kbps: 8 } }],
  ["bitrate_128", { rateControl: { mode: "cbr", kbps: 128 } }],
  ["outputSampleRate_44100", { outputSampleRate: 44100 }],
  ["outputSampleRate_8000", { outputSampleRate: 8000 }],
] as const)("MP3 옵션 %s의 출력이 스냅샷과 일치한다", async (key, options) => {
  expectFile(await encode(smallWavData, options), `test_${key}.mp3`);
});

test("유효하지 않은 품질, 비트레이트, 출력 샘플레이트를 거부한다", async () => {
  const common = { channels: 2, sampleRate } as const;
  await expect(
    codec.createSession({ ...common, rateControl: { mode: "vbr", quality: 10 } }),
  ).rejects.toMatchObject({ code: "invalid-option" });
  await expect(
    // @ts-expect-error 지원하지 않는 비트레이트의 런타임 검증
    codec.createSession({ ...common, rateControl: { mode: "cbr", kbps: 1 } }),
  ).rejects.toMatchObject({ code: "invalid-option" });
  await expect(
    // @ts-expect-error 지원하지 않는 샘플레이트의 런타임 검증
    codec.createSession({ ...common, outputSampleRate: 5 }),
  ).rejects.toMatchObject({ code: "invalid-option" });
});

test("큰 스테레오 입력의 출력이 스냅샷과 일치한다", async () => {
  expectFile(await encode(wavData, { rateControl: { mode: "cbr", kbps: 48 } }), "large.mp3");
});

test("모노 입력의 출력이 스냅샷과 일치한다", async () => {
  expectFile(await encode(smallWavData.slice(0, 1)), "mono.mp3");
});

describe("MP3 Xing/Info 태그", () => {
  // 태그는 첫 프레임의 사이드 정보 뒤에 있다. MPEG-1은 스테레오 36바이트, 모노 21바이트다.
  function readTag(bytes: Uint8Array, channels: number) {
    const at = channels === 1 ? 21 : 36;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      id: Buffer.from(bytes.subarray(at, at + 4)).toString("latin1"),
      flags: view.getUint32(at + 4),
      frames: view.getUint32(at + 8),
      bytes: view.getUint32(at + 12),
    };
  }

  test.each([
    ["기본 VBR 스테레오", 2, {}, "Xing"],
    ["기본 VBR 모노", 1, {}, "Xing"],
    ["CBR 128 스테레오", 2, { rateControl: { mode: "cbr", kbps: 128 } }, "Info"],
  ] as const)(
    "%s 출력의 태그가 프레임 수와 바이트 수를 담는다",
    async (_name, channels, options, id) => {
      const pcm = smallWavData.slice(0, channels);
      const output = await encode(pcm, options);
      const frames = mpeg1Frames(output);
      // 태그 프레임은 오디오 프레임 수에 들어가지 않고, 바이트 수는 태그 프레임을 포함한 전체 길이다.
      expect(readTag(output, channels)).toEqual({
        id,
        flags: 0xf,
        frames: frames.length - 1,
        bytes: output.length,
      });
    },
  );

  test("패치는 첫 프레임 전체를 덮어쓰는 하나뿐이다", async () => {
    const { raw, patches } = await run(smallWavData);
    const [first] = mpeg1Frames(raw);
    expect(patches).toHaveLength(1);
    expect(patches[0].offset).toBe(0);
    expect(patches[0].bytes.length).toBe(first.length);
    // 헤더(4바이트)는 같고 사이드 정보 이후만 바뀐다.
    expect(Buffer.from(patches[0].bytes.subarray(0, 4))).toEqual(raw.subarray(0, 4));
  });

  test("프레임에 태그가 들어가지 않는 CBR 설정은 패치가 없고 첫 프레임이 오디오다", async () => {
    // LAME은 태그가 프레임 크기를 넘는 설정(48 kHz 스테레오 48 kbit/s 등)에서는 태그를 쓰지 않는다.
    // 이때 LAME이 MPEG-2를 고를 수 있어 MPEG-1 파서 대신 첫 프레임 안의 태그 문자열만 찾는다.
    const { raw, patches } = await run(smallWavData, { rateControl: { mode: "cbr", kbps: 48 } });
    expect(patches).toEqual([]);
    expect(raw[0]).toBe(0xff);
    expect(Buffer.from(raw.subarray(0, 64)).toString("latin1")).not.toMatch(/Xing|Info/);
  });

  test("패치를 적용하지 않은 출력의 첫 프레임은 태그가 비어 있는 유효한 프레임이다", async () => {
    const { raw } = await run(smallWavData);
    const [first] = mpeg1Frames(raw);
    expect(raw.subarray(4, first.length).every((byte) => byte === 0)).toBe(true);
  });

  test("patchable:false 출력은 빈 Xing/Info 프레임 없이 오디오 프레임으로 시작하고 패치가 없다", async () => {
    const patchable = await run(smallWavData);
    const streaming = await run(smallWavData, { patchable: false });
    expect(streaming.patches).toEqual([]);

    const frames = mpeg1Frames(streaming.raw);
    const patchableFrames = mpeg1Frames(patchable.raw);
    // 태그 프레임 하나만큼 짧고, 나머지 프레임 수는 같다.
    expect(frames).toHaveLength(patchableFrames.length - 1);
    expect(streaming.raw.length).toBe(patchable.raw.length - patchableFrames[0].length);
    // 첫 프레임은 사이드 정보가 비어 있지 않은 오디오 프레임이고 태그 문자열이 없다.
    expect(streaming.raw.subarray(4, frames[0].length).some((byte) => byte !== 0)).toBe(true);
    for (const { offset } of frames) {
      expect(
        Buffer.from(streaming.raw.subarray(offset + 4, offset + 40)).toString("latin1"),
      ).not.toMatch(/Xing|Info/);
    }
  });

  test("patchable:false는 CBR에서도 태그 프레임과 패치가 없다", async () => {
    const { raw, patches } = await run(smallWavData, {
      patchable: false,
      rateControl: { mode: "cbr", kbps: 128 },
    });
    expect(patches).toEqual([]);
    expect(Buffer.from(raw.subarray(0, 64)).toString("latin1")).not.toMatch(/Xing|Info/);
    mpeg1Frames(raw);
  });

  test("쓰기 단위를 나눠도 출력과 패치가 같다", async () => {
    const whole = await run(smallWavData);
    for (const writeFrames of [1, 1151, 1152, 4097]) {
      expect(await run(smallWavData, {}, writeFrames), `${writeFrames}프레임`).toEqual(whole);
    }
  });

  // 일회성 실측(샘플레이트 4종 x 채널 2종 x 옵션 15종 x 첫 쓰기 0·1·10·576·1152·1153·3000프레임, 세션이 열린 조합의
  // 패치 742건): 첫 쓰기가 1프레임 이상인 636건은 첫 encode()가 태그 프레임 전체를 내보내 청크 경계를 넘지 않았다. 첫 쓰기가 비어 있으면 첫 청크가 비고 패치는 뒤쪽 청크(`finish()`만 부르면 `tail`)에 있다.
  test.each([
    ["VBR 기본", {}],
    ["CBR 128", { rateControl: { mode: "cbr", kbps: 128 } }],
    ["CBR 320", { rateControl: { mode: "cbr", kbps: 320 } }],
  ] as const)(
    "%s에서 첫 쓰기가 1프레임 이상이면 패치가 첫 청크 안에 있다",
    async (_name, options) => {
      for (const firstFrames of [1, 100, 1152, 1153, 5000]) {
        const { chunks, patches } = await encodeChunks(
          codec,
          smallWavData.map((channel) => channel.subarray(0, firstFrames)),
          { ...options, sampleRate },
        );
        expect(patches, `${firstFrames}프레임`).toHaveLength(1);
        expect(
          patches[0].offset + patches[0].bytes.length,
          `${firstFrames}프레임`,
        ).toBeLessThanOrEqual(chunks[0].length);
      }
    },
  );

  test("첫 쓰기가 비어 있으면 첫 청크가 비고 패치는 뒤쪽 청크에 있어 청크 목록으로 적용해야 한다", async () => {
    const session = await codec.createSession({ channels: 2, sampleRate });
    try {
      const empty = smallWavData.map((channel) => channel.subarray(0, 0));
      const chunks = [session.encode(empty), session.encode(smallWavData)];
      const { tail, patches } = session.finish();
      chunks.push(tail);
      expect(chunks[0]).toHaveLength(0);
      expect(patches).toHaveLength(1);
      // 패치는 첫 오디오 청크(청크 1) 안에 있다. 청크 0만 보고 적용하면 범위를 벗어난다.
      expect(patches[0].offset + patches[0].bytes.length).toBeLessThanOrEqual(chunks[1].length);
      expect(() => applyPatches(chunks.slice(0, 1), patches)).toThrowError(
        expect.objectContaining({ code: "invalid-patch" }),
      );
      applyPatches(chunks, patches);
      mpeg1Frames(Buffer.concat(chunks));
    } finally {
      session.dispose();
    }
  });

  test("청크 목록에 적용한 결과가 이어 붙인 출력에 적용한 결과와 같다", async () => {
    for (const writeFrames of [1, 1151, 1152, 4097, Infinity]) {
      const { chunks, patches } = await encodeChunks(
        codec,
        smallWavData,
        { sampleRate },
        writeFrames,
      );
      const whole = Buffer.concat(chunks);
      applyPatches(whole, patches);
      applyPatches(chunks, patches);
      expect(Buffer.concat(chunks).equals(whole), `${writeFrames}프레임`).toBe(true);
    }
  });

  test("입력 없이 종료해도 패치는 이미 내보낸 출력 안에 있다", async () => {
    const session = await codec.createSession({ channels: 1, sampleRate });
    const { tail, patches } = session.finish();
    const output = Buffer.from(tail);
    session.dispose();
    applyPatches(output, patches);
    expect(patches.length).toBeLessThanOrEqual(1);
  });
});
