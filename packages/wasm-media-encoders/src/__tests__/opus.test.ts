import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { applyPatches, loadCodec } from "../entries/opus";
import { encodeChunks } from "./encodeChunks";
import { expectFile } from "./fileMatcher";

// 코덱은 한 번만 불러오고 세션만 새로 만든다.
const codec = await loadCodec();

// 빌드(Makefile)와 이 테스트가 함께 쓰는 vendor 문자열의 고정값.
const vendorVersions = JSON.parse(
  readFileSync(new URL("../../vendor-versions.json", import.meta.url), "utf8"),
) as { opus: { packageVersion: string } };

interface OggPage {
  type: number;
  granule: bigint;
  serial: number;
  packets: Uint8Array[];
}

// 패킷이 페이지 경계를 넘지 않는 작은 출력만 다루는 최소 Ogg 파서다.
function parseOgg(bytes: Uint8Array): OggPage[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pages: OggPage[] = [];
  for (let offset = 0; offset < bytes.length;) {
    expect(Buffer.from(bytes.subarray(offset, offset + 4)).toString("latin1")).toBe("OggS");
    const segments = bytes[offset + 26];
    const lacing = bytes.subarray(offset + 27, offset + 27 + segments);
    let cursor = offset + 27 + segments;
    const packets: Uint8Array[] = [];
    let size = 0;
    for (const lace of lacing) {
      size += lace;
      if (lace < 255) {
        packets.push(bytes.subarray(cursor, cursor + size));
        cursor += size;
        size = 0;
      }
    }
    pages.push({
      type: bytes[offset + 5],
      granule: view.getBigInt64(offset + 6, true),
      serial: view.getInt32(offset + 14, true),
      packets,
    });
    offset = cursor + size;
  }
  return pages;
}

function tone(frames: number, channels: number, sampleRate: number) {
  return Array.from({ length: channels }, (_, channel) =>
    Float32Array.from(
      { length: frames },
      (_, frame) =>
        0.3 * Math.sin((2 * Math.PI * (channel === 0 ? 440 : 660) * frame) / sampleRate),
    ),
  );
}

async function encode(
  pcm: readonly Float32Array[],
  sampleRate: number,
  writeFrames = Infinity,
  options: Partial<Parameters<typeof codec.createSession>[0]> = {},
) {
  const { chunks } = await encodeChunks(
    codec,
    pcm,
    { sampleRate, oggSerialNo: 7, ...options },
    writeFrames,
  );
  return Buffer.concat(chunks);
}

describe("Opus 출력 구조", () => {
  test.each([
    [1, 48000],
    [2, 48000],
    [2, 16000],
    [1, 8000],
    // libopus가 직접 받지 않아 48 kHz로 리샘플링하는 샘플레이트
    [2, 44100],
    [1, 22050],
    [2, 96000],
    [1, 11025],
    [1, 192000],
  ])(
    "%s채널 %s Hz의 헤더와 마지막 granule position이 RFC 7845와 일치한다",
    async (channels, rate) => {
      const frames = 10000;
      const pages = parseOgg(await encode(tone(frames, channels, rate), rate));
      const [head, tags] = [pages[0].packets[0], pages[1].packets[0]];

      // OpusHead는 단독 BOS 페이지, OpusTags는 그 다음 페이지에 있어야 한다.
      expect(pages[0].type & 0x02).toBe(0x02);
      expect(pages[0].packets).toHaveLength(1);
      expect(Buffer.from(head.subarray(0, 8)).toString("latin1")).toBe("OpusHead");
      expect(head[8]).toBe(1);
      expect(head[9]).toBe(channels);
      const headView = new DataView(head.buffer, head.byteOffset, head.byteLength);
      const preSkip = headView.getUint16(10, true);
      expect(preSkip).toBeGreaterThan(0);
      expect(headView.getUint32(12, true)).toBe(rate);
      expect(Buffer.from(tags.subarray(0, 8)).toString("latin1")).toBe("OpusTags");
      expect(pages[1].packets).toHaveLength(1);

      // 디코더가 pre-skip을 버린 뒤 입력 길이만큼만 내도록 마지막 granule이 정해진다.
      const last = pages[pages.length - 1];
      expect(last.type & 0x04).toBe(0x04);
      expect(last.granule).toBe(BigInt(preSkip + Math.round((frames * 48000) / rate)));
      expect(new Set(pages.map((page) => page.serial))).toEqual(new Set([7]));
    },
  );

  test("쓰기 없이 종료해도 pre-skip만큼의 granule을 가진 유효한 스트림을 만든다", async () => {
    const session = await codec.createSession({ channels: 1, sampleRate: 48000, oggSerialNo: 1 });
    const pages = parseOgg(session.finish().tail);
    session.dispose();
    const head = pages[0].packets[0];
    const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true);
    expect(pages[pages.length - 1].granule).toBe(BigInt(preSkip));
  });

  test("프레임(960)의 배수가 아닌 쓰기 단위로 나눠도 출력이 같다", async () => {
    const pcm = tone(30000, 2, 48000);
    const whole = await encode(pcm, 48000);
    for (const writeFrames of [1, 959, 960, 961, 5000]) {
      expect(await encode(pcm, 48000, writeFrames), `${writeFrames}프레임`).toEqual(whole);
    }
  });

  test("리샘플링하는 입력도 쓰기 단위를 나눠도 출력이 같다", async () => {
    const pcm = tone(30000, 2, 44100);
    const whole = await encode(pcm, 44100);
    for (const writeFrames of [1, 441, 959, 4096, 5000, 16384]) {
      expect(await encode(pcm, 44100, writeFrames), `${writeFrames}프레임`).toEqual(whole);
    }
  });

  test("리샘플링하는 입력은 길이가 달라도 마지막 granule이 입력 길이에 비례한다", async () => {
    for (const frames of [1, 100, 882, 20000, 44101]) {
      const pages = parseOgg(await encode(tone(frames, 1, 44100), 44100));
      const head = pages[0].packets[0];
      const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true);
      const last = pages[pages.length - 1];
      expect(last.granule, `${frames}프레임`).toBe(
        BigInt(preSkip + Math.round((frames * 48000) / 44100)),
      );
    }
  });

  test("비트레이트가 높을수록 출력이 커진다", async () => {
    const pcm = tone(48000, 2, 48000);
    const low = await encode(pcm, 48000, Infinity, { bitrate: 24000 });
    const high = await encode(pcm, 48000, Infinity, { bitrate: 192000 });
    expect(high.length).toBeGreaterThan(low.length);
  });
});

describe("Opus 인코딩 옵션", () => {
  const pcm = tone(48000, 2, 48000);

  test("기본값은 옵션을 명시한 기본값과 같은 출력을 만든다", async () => {
    expect(
      await encode(pcm, 48000, Infinity, {
        complexity: 10,
        bitrateMode: "cvbr",
        signalType: "auto",
      }),
    ).toEqual(await encode(pcm, 48000));
  });

  test("복잡도를 바꾸면 출력이 달라진다", async () => {
    const low = await encode(pcm, 48000, Infinity, { complexity: 0 });
    expect(low).not.toEqual(await encode(pcm, 48000));
  });

  test("신호 종류를 바꾸면 출력이 달라진다", async () => {
    // 낮은 비트레이트에서 코딩 모드(SILK/CELT) 선택이 달라진다.
    const options = { bitrate: 16000 };
    const voice = await encode(pcm, 48000, Infinity, { ...options, signalType: "voice" });
    const music = await encode(pcm, 48000, Infinity, { ...options, signalType: "music" });
    expect(voice).not.toEqual(music);
  });

  test("CBR은 무음이 아닌 입력에서 패킷 크기가 일정하다", async () => {
    const noise = Array.from({ length: 2 }, (_, channel) =>
      Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * (0.37 + channel) * 1.7) * 0.5),
    );
    const sizes = (bytes: Uint8Array) =>
      parseOgg(bytes)
        .slice(2)
        .flatMap((page) => page.packets.map((packet) => packet.length));
    const cbr = sizes(await encode(noise, 48000, Infinity, { bitrateMode: "cbr", bitrate: 64000 }));
    const vbr = sizes(await encode(noise, 48000, Infinity, { bitrateMode: "vbr", bitrate: 64000 }));
    expect(new Set(cbr.slice(0, -1)).size).toBe(1);
    expect(new Set(vbr.slice(0, -1)).size).toBeGreaterThan(1);
  });

  test.each([-1, 11, 2.5, NaN])("유효하지 않은 complexity %s를 거부한다", async (complexity) => {
    await expect(
      codec.createSession({ channels: 1, sampleRate: 48000, complexity }),
    ).rejects.toMatchObject({
      code: "invalid-option",
      message: expect.stringContaining("Invalid Opus complexity"),
    });
  });

  test.each([
    ["bitrateMode", "abr", "Invalid Opus bitrateMode: abr"],
    ["bitrateMode", "toString", "Invalid Opus bitrateMode: toString"],
    ["signalType", "speech", "Invalid Opus signalType: speech"],
  ])("알 수 없는 %s %s를 거부한다", async (key, value, message) => {
    await expect(
      codec.createSession({ channels: 1, sampleRate: 48000, [key]: value } as never),
    ).rejects.toMatchObject({
      code: "invalid-option",
      message: expect.stringContaining(message),
    });
  });
});

describe("Opus 입력 검증", () => {
  test.each([7999, 192001, 1000])(
    "허용 범위 밖의 샘플레이트 %s를 세션 인스턴스를 만들기 전에 거부한다",
    async (sampleRate) => {
      await expect(codec.createSession({ channels: 1, sampleRate })).rejects.toMatchObject({
        code: "invalid-option",
        message: expect.stringContaining(`Invalid sample rate for Opus: ${sampleRate}`),
      });
      expect(fetchMock.mock.calls).toHaveLength(0);
    },
  );

  test.each([5999, 510001, 64000.5, NaN])(
    "유효하지 않은 비트레이트 %s를 거부한다",
    async (bitrate) => {
      await expect(
        codec.createSession({ channels: 1, sampleRate: 48000, bitrate }),
      ).rejects.toMatchObject({
        code: "invalid-option",
        message: expect.stringContaining("Invalid Opus bitrate"),
      });
    },
  );

  test("알 수 없는 application을 거부한다", async () => {
    await expect(
      codec.createSession({
        channels: 1,
        sampleRate: 48000,
        application: "music" as unknown as "audio",
      }),
    ).rejects.toMatchObject({
      code: "invalid-option",
      message: expect.stringContaining("Invalid Opus application: music"),
    });
  });
});

describe("Opus 스냅샷", () => {
  test("OpusTags의 vendor 문자열이 vendor-versions.json의 고정값과 같다", async () => {
    // libopus의 CMake가 git 태그로 버전을 정하면 서브모듈을 얕게 받은 환경(CI)에서 이 문자열과 스냅샷이 어긋난다.
    const pcm = tone(4800, 1, 48000);
    const [, tags] = parseOgg(await encode(pcm, 48000)).map((page) => page.packets[0]);
    expect(
      Buffer.from(tags.subarray(0, 8)).toString("latin1"),
      "두 번째 페이지가 OpusTags여야 한다",
    ).toBe("OpusTags");
    const length = new DataView(tags.buffer, tags.byteOffset).getUint32(8, true);
    expect(
      Buffer.from(tags.subarray(12, 12 + length)).toString("utf8"),
      "vendor 문자열이 다르면 Makefile의 git 차단(-DOPUS_PACKAGE_VERSION)이나 vendor-versions.json을 확인한다",
    ).toBe(`libopus ${vendorVersions.opus.packageVersion}`);
  });

  test("스테레오 48 kHz 출력이 스냅샷과 일치한다", async () => {
    expectFile(await encode(tone(48000, 2, 48000), 48000), "test_opus_stereo.ogg");
  });

  test("모노 16 kHz 출력이 스냅샷과 일치한다", async () => {
    expectFile(await encode(tone(16000, 1, 16000), 16000), "test_opus_mono_16k.ogg");
  });
});

test("작게 나눈 PCM에서 만든 WebM 청크에 패치를 적용하면 단발 결과와 같다", async () => {
  const pcm = Float32Array.from({ length: 101111 }, (_, i) => 0.2 * Math.sin(i / 16));
  const options = { sampleRate: 48000, container: "webm" } as const;
  const session = await codec.createSession({ ...options, channels: 1 });
  try {
    const chunks = [];
    for (let offset = 0; offset < pcm.length; offset += 997) {
      chunks.push(session.encode([pcm.subarray(offset, offset + 997)]));
    }
    const { tail, patches } = session.finish();
    expect(session).toMatchObject({
      mimeType: "audio/webm",
      mimeTypeWithCodecs: 'audio/webm; codecs="opus"',
      extension: "webm",
    });
    expect(codec.mimeType).toBe("audio/ogg");
    expect(patches).toHaveLength(2);
    chunks.push(tail);
    applyPatches(chunks, patches);
    const output = await codec.encodeAudio({ ...options, pcm: [pcm] });
    expect(Buffer.concat(chunks).equals(Buffer.from(output.bytes))).toBe(true);
  } finally {
    session.dispose();
  }
});

test("지원하지 않는 Opus 컨테이너는 옵션 오류로 거부한다", async () => {
  await expect(
    codec.createSession({
      channels: 1,
      sampleRate: 48000,
      // @ts-expect-error JS에서 타입 범위 밖 문자열을 넘기는 경우다.
      container: "mp4",
    }),
  ).rejects.toMatchObject({ code: "invalid-option" });
});
