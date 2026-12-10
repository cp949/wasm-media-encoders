import { beforeAll, test, expect, describe } from "vitest";
import { readFile } from "node:fs/promises";
import { applyPatches, codecs, loadCodec } from "../index";
import { encodeChunks } from "./encodeChunks";

const wasm: Record<string, Buffer<ArrayBuffer>> = {};
// Opus는 8/12/16/24/48 kHz만 받는다.
const sampleRates = { mp3: 44100, vorbis: 44100, opus: 48000, flac: 44100 } as const;
const names = ["mp3", "vorbis", "opus", "flac"] as const;

beforeAll(async () => {
  for (const name of names) {
    wasm[name] = await readFile(new URL(`../wasm/build/${name}.wasm`, import.meta.url));
  }
});

describe("코덱 메타데이터", () => {
  test.each([
    ["mp3", "audio/mpeg", "audio/mpeg", "mp3"],
    ["vorbis", "audio/ogg", 'audio/ogg; codecs="vorbis"', "ogg"],
    ["opus", "audio/ogg", 'audio/ogg; codecs="opus"', "opus"],
    ["flac", "audio/flac", "audio/flac", "flac"],
  ] as const)(
    "%s의 MIME, 코덱을 밝힌 MIME, 확장자를 핸들과 세션과 결과에 싣는다",
    async (name, mimeType, mimeTypeWithCodecs, extension) => {
      const expected = { mimeType, mimeTypeWithCodecs, extension };
      expect(codecs[name]).toEqual({ name, ...expected });

      const codec = await loadCodec(name);
      expect(codec).toMatchObject({ name, ...expected });
      const options = { channels: 1, sampleRate: sampleRates[name] } as const;
      const session = await codec.createSession(options);
      expect(session).toMatchObject(expected);
      session.dispose();

      const result = await codec.encodeAudio({
        sampleRate: sampleRates[name],
        pcm: [new Float32Array(sampleRates[name] / 10)],
      });
      expect(result).toMatchObject(expected);
      expect(result.bytes.byteLength).toBeGreaterThan(0);
    },
  );
});

describe("인코딩 세션", () => {
  test.each(names)(
    "청크 인코딩을 종료하면 추가 인코딩과 중복 종료를 invalid-state로 거부한다 (%s)",
    async (name) => {
      const codec = await loadCodec(name, { wasm: wasm[name] });
      const session = await codec.createSession({ channels: 2, sampleRate: sampleRates[name] });
      try {
        const channel = new Float32Array(sampleRates[name]);
        expect(() => session.encode([channel])).toThrowError(
          expect.objectContaining({ code: "invalid-pcm", recoverable: true }),
        );
        expect(() => session.encode([channel, channel.subarray(0, 1)])).toThrowError(
          expect.objectContaining({ code: "invalid-pcm" }),
        );
        expect(session.encode([channel.subarray(0, 0), channel.subarray(0, 0)])).toHaveLength(0);
        const written = session.encode([channel, channel]).byteLength;
        expect(written + session.finish().tail.byteLength).toBeGreaterThan(0);
        expect(() => session.encode([channel, channel])).toThrowError(
          expect.objectContaining({ code: "invalid-state" }),
        );
        expect(() => session.finish()).toThrowError(
          expect.objectContaining({ code: "invalid-state" }),
        );
      } finally {
        session.dispose();
      }
      expect(() => session.dispose()).not.toThrow();
      expect(() => session.finish()).toThrow(/disposed/);
    },
  );

  test("invalid-pcm 뒤에도 같은 세션으로 인코딩을 이어갈 수 있다", async () => {
    const codec = await loadCodec("vorbis");
    const session = await codec.createSession({ channels: 2, sampleRate: 44100 });
    try {
      expect(() => session.encode([new Float32Array(10)])).toThrow();
      expect(
        session.encode([new Float32Array(44100), new Float32Array(44100)]).length,
      ).toBeGreaterThanOrEqual(0);
      expect(session.finish().tail.length).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });

  test("세션은 인스턴스를 따로 가지므로 한 핸들의 세션을 동시에 인코딩해도 출력이 섞이지 않는다", async () => {
    const codec = await loadCodec("flac");
    const a = await codec.createSession({ channels: 1, sampleRate: 44100 });
    const b = await codec.createSession({ channels: 1, sampleRate: 44100 });
    try {
      const first = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i * 0.05) / 3);
      const second = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i * 0.2) / 3);
      const outA = [a.encode([first]), a.finish().tail];
      b.encode([second]);
      const alone = await loadCodec("flac").then((c) =>
        c.encodeAudio({ sampleRate: 44100, pcm: [first] }),
      );
      const joined = Buffer.concat(outA);
      // 패치(MD5, 총 샘플 수)를 적용하기 전이라 앞 42바이트(STREAMINFO까지)를 빼고 비교한다.
      expect(joined.subarray(42).equals(Buffer.from(alone.bytes).subarray(42))).toBe(true);
    } finally {
      a.dispose();
      b.dispose();
    }
  });

  test("쓰기 전 해제한 세션은 다시 사용할 수 없다", async () => {
    const codec = await loadCodec("vorbis", { wasm: await WebAssembly.compile(wasm.vorbis) });
    const session = await codec.createSession({ sampleRate: 44100, channels: 1 });
    session.dispose();
    expect(() => session.dispose()).not.toThrow();
    expect(() => session.encode([new Float32Array(1024)])).toThrow(/disposed/);
    expect(() => session.finish()).toThrow(/disposed/);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  test.each(names)("후속 인코딩과 자원 해제 뒤에도 청크의 내용이 유지된다 (%s)", async (name) => {
    const codec = await loadCodec(name);
    const session = await codec.createSession({ channels: 1, sampleRate: sampleRates[name] });
    const first = Float32Array.from({ length: 65536 }, (_, frame) => Math.sin(frame * 0.09) / 3);
    const second = Float32Array.from({ length: 65536 }, (_, frame) => Math.cos(frame * 0.31) / 3);
    try {
      const chunk = session.encode([first]);
      expect(chunk.byteLength).toBeGreaterThan(0);
      const original = Buffer.from(chunk);
      session.encode([second]);
      const { tail } = session.finish();
      expect(tail.byteLength).toBeGreaterThan(0);
      const originalTail = Buffer.from(tail);
      session.dispose();

      expect(chunk.buffer.byteLength).toBe(chunk.byteLength);
      expect(tail.buffer.byteLength).toBe(tail.byteLength);
      expect(Buffer.from(chunk).equals(original)).toBe(true);
      expect(Buffer.from(tail).equals(originalTail)).toBe(true);
    } finally {
      session.dispose();
    }
  });

  test.each(names)(
    "단발 변환과 같은 크기의 청크 변환은 동일한 오디오를 생성한다 (%s)",
    async (name) => {
      const sampleRate = sampleRates[name];
      const options = name === "mp3" || name === "flac" ? {} : { oggSerialNo: 17 };
      const pcm = [
        Float32Array.from({ length: sampleRate }, (_, frame) => Math.sin(frame * 0.07) / 3),
      ];
      const codec = await loadCodec(name);
      const result = await codec.encodeAudio({ ...options, sampleRate, pcm });
      const { chunks, patches } = await encodeChunks(codec, pcm, { ...options, sampleRate }, 16384);
      // 청크를 이어 붙이지 않고 패치를 적용해도 encodeAudio와 같은 출력이 된다.
      applyPatches(chunks, patches);
      const chunked = Buffer.concat(chunks);

      expect(result.bytes.byteLength).toBeGreaterThan(0);
      expect(Buffer.from(result.bytes).equals(chunked)).toBe(true);
    },
  );

  test.each([0, -1, NaN, Infinity, 44100.5, 2 ** 32 + 44100])(
    "유효하지 않은 샘플레이트 %s는 세션 인스턴스를 만들기 전에 invalid-option으로 거부한다",
    async (sampleRate) => {
      const codec = await loadCodec("mp3");
      await expect(codec.createSession({ channels: 1, sampleRate })).rejects.toMatchObject({
        code: "invalid-option",
        message: expect.stringContaining("Invalid sample rate"),
      });
    },
  );

  test("유효하지 않은 채널 수는 invalid-option으로 거부한다", async () => {
    const codec = await loadCodec("mp3");
    await expect(
      codec.createSession({ channels: 3 as 1, sampleRate: 44100 }),
    ).rejects.toMatchObject({ code: "invalid-option" });
  });

  test.each([
    { mode: "cbr", kbps: 128 },
    { mode: "vbr", quality: 2.5 },
  ] as const)("MP3 옵션으로 CBR 또는 VBR을 지정할 수 있다 (%j)", async (rateControl) => {
    const codec = await loadCodec("mp3");
    const session = await codec.createSession({ channels: 1, sampleRate: 44100, rateControl });
    try {
      const written = session.encode([new Float32Array(44100)]).byteLength;
      expect(written + session.finish().tail.byteLength).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });

  test("MP3의 유효하지 않은 VBR 품질은 invalid-option으로 거부한다", async () => {
    const codec = await loadCodec("mp3");
    await expect(
      codec.createSession({
        channels: 1,
        sampleRate: 44100,
        rateControl: { mode: "vbr", quality: NaN },
      }),
    ).rejects.toMatchObject({
      code: "invalid-option",
      message: expect.stringMatching(/Invalid VBR quality/),
    });
  });
});
