import { describe, beforeAll, test, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { loadCodec as loadAny, loaders } from "../index";
import { layouts } from "../generated/layouts";
import { buildHandmadeWasm } from "./handmadeWasm";
import { name, version } from "../../package.json";

const sessionOptions = { sampleRate: 44100, channels: 1 } as const;

const mp3 = {
  codecId: "mp3",
  abiVersion: 4,
  paramsSize: layouts.mp3.size,
  paramsSchema: layouts.mp3.schema,
};

describe("로드 시점의 호환성 검사", () => {
  test("검사를 통과하는 최소 WASM은 로드한다", async () => {
    const codec = await loadAny("mp3", { wasm: buildHandmadeWasm(mp3) });
    expect(codec.mimeType).toBe("audio/mpeg");
  });

  test("ABI 버전이 없는 WASM은 초기화 전에 wasm-incompatible로 거부한다", async () => {
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    await expect(loadAny("mp3", { wasm })).rejects.toMatchObject({
      code: "wasm-incompatible",
      message: "WASM ABI version mismatch. Expected: 4. Loaded: missing",
    });
  });

  test("다른 ABI 버전의 WASM은 _initialize가 없어도 ABI 오류로 거부한다", async () => {
    const wasm = buildHandmadeWasm({ ...mp3, abiVersion: 5, initialize: false });
    await expect(loadAny("mp3", { wasm })).rejects.toMatchObject({
      code: "wasm-incompatible",
      message: "WASM ABI version mismatch. Expected: 4. Loaded: 5",
    });
  });

  test("파라미터 구조체 크기가 다른 WASM은 로드를 거부한다", async () => {
    const wasm = buildHandmadeWasm({ ...mp3, paramsSize: layouts.mp3.size + 4 });
    await expect(loadAny("mp3", { wasm })).rejects.toMatchObject({
      code: "wasm-incompatible",
      message: `WASM parameter size mismatch. JS expected ${layouts.mp3.size} bytes, WASM has ${layouts.mp3.size + 4}`,
    });
  });

  test("크기가 같아도 스키마 해시가 다른 WASM은 로드를 거부한다", async () => {
    const wasm = buildHandmadeWasm({ ...mp3, paramsSchema: layouts.mp3.schema ^ 0x10 });
    await expect(loadAny("mp3", { wasm })).rejects.toMatchObject({
      code: "wasm-incompatible",
      message: expect.stringContaining("WASM parameter schema mismatch"),
    });
  });

  test("바이트가 WASM이 아니면 wasm-load-failed로 거부한다", async () => {
    await expect(loadAny("mp3", { wasm: Uint8Array.of(1, 2, 3) })).rejects.toMatchObject({
      code: "wasm-load-failed",
    });
  });

  test("알 수 없는 코덱 이름은 unsupported-codec으로 거부한다", async () => {
    await expect(loadAny("aac" as "mp3")).rejects.toMatchObject({ code: "unsupported-codec" });
    await expect(loadAny("toString" as "mp3")).rejects.toMatchObject({
      code: "unsupported-codec",
    });
  });
});

describe.each([
  ["mp3", "audio/mpeg", "mp3.wasm", 44100],
  ["vorbis", "audio/ogg", "vorbis.wasm", 44100],
  ["opus", "audio/ogg", "opus.wasm", 48000],
  ["flac", "audio/flac", "flac.wasm", 44100],
] as const)("WASM 로딩 (%s)", (codecName, mimeType, filename, sampleRate) => {
  const options = { sampleRate, channels: 1 } as const;
  let wasm: Buffer<ArrayBuffer>;
  const url = `https://example.com/${filename}`;
  const respond = (init: ResponseInit & { body?: BodyInit } = {}) => {
    const { body, ...rest } = init;
    return new Response(body ?? wasm, {
      headers: { "Content-Type": "application/wasm" },
      ...rest,
    });
  };

  beforeAll(async () => {
    wasm = await readFile(new URL(`../wasm/build/${filename}`, import.meta.url));
  });

  test("data URL, 바이트, 사전 컴파일한 모듈을 받아들인다", async () => {
    fetchMock.dontMockIf(/data:application\/wasm;base64/, () => {
      throw new Error("Unknown request");
    });
    for (const source of [
      "data:application/wasm;base64," + wasm.toString("base64"),
      wasm,
      await WebAssembly.compile(wasm),
    ]) {
      const codec = await loadAny(codecName, { wasm: source });
      expect(codec.mimeType).toBe(mimeType);
      (await codec.createSession(options)).dispose();
    }
  });

  test("기본 WASM은 Node.js에서 패키지의 바이너리를 읽는다", async () => {
    const codec = await loadAny(codecName);
    (await codec.createSession(options)).dispose();
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  test("사용자 지정 URL에서 바이너리를 가져온다", async () => {
    fetchMock.mockResponse(async () => respond());
    const codec = await loadAny(codecName, { wasm: url });
    (await codec.createSession(options)).dispose();
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe(url);
  });

  test("로드한 핸들로 세션을 여러 번 만들어도 fetch는 한 번이다", async () => {
    fetchMock.mockResponse(async () => respond());
    const codec = await loadAny(codecName, { wasm: url });
    const sessions = await Promise.all([1, 2, 3].map(() => codec.createSession(options)));
    for (const session of sessions) session.dispose();
    expect(fetchMock.mock.calls).toHaveLength(1);
  });

  test("404 응답은 본문을 컴파일하지 않고 상태 코드와 함께 wasm-load-failed로 거부한다", async () => {
    fetchMock.mockResponse(
      async () =>
        new Response("<html>Not Found</html>", {
          status: 404,
          statusText: "Not Found",
          headers: { "Content-Type": "text/html" },
        }),
    );
    await expect(loadAny(codecName, { wasm: url })).rejects.toMatchObject({
      code: "wasm-load-failed",
      message: expect.stringContaining("404 Not Found"),
    });
  });

  test("200이지만 HTML 본문이면 Content-Type을 포함해 wasm-load-failed로 거부한다", async () => {
    fetchMock.mockResponse(
      async () =>
        new Response("<html>SPA fallback</html>", { headers: { "Content-Type": "text/html" } }),
    );
    await expect(loadAny(codecName, { wasm: url })).rejects.toMatchObject({
      code: "wasm-load-failed",
      message: expect.stringContaining("content-type: text/html"),
    });
  });

  test("MIME이 application/wasm이 아니어도 바이트가 정상이면 바이트 경로로 로드한다", async () => {
    fetchMock.mockResponse(
      async () => new Response(wasm, { headers: { "Content-Type": "application/octet-stream" } }),
    );
    const codec = await loadAny(codecName, { wasm: url });
    (await codec.createSession(options)).dispose();
  });

  test("Content-Type이 없어도 바이트가 정상이면 로드한다", async () => {
    fetchMock.mockResponse(async () => new Response(wasm));
    await loadAny(codecName, { wasm: url });
  });

  test("compileStreaming이 없으면 URL 응답을 바이트로 읽는다", async () => {
    fetchMock.mockResponse(async () => respond());
    const streaming = WebAssembly.compileStreaming;
    Reflect.deleteProperty(WebAssembly, "compileStreaming");
    try {
      await loadAny(codecName, { wasm: url });
      expect(fetchMock.mock.calls).toHaveLength(1);
    } finally {
      WebAssembly.compileStreaming = streaming;
    }
  });

  test("네트워크 오류는 cause를 보존한 wasm-load-failed로 거부한다", async () => {
    const networkError = new TypeError("fetch failed");
    fetchMock.mockImplementation(() => Promise.reject(networkError));
    await expect(loadAny(codecName, { wasm: url })).rejects.toMatchObject({
      code: "wasm-load-failed",
      cause: networkError,
    });
  });

  test("취소한 신호는 aborted로 거부한다", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      loadAny(codecName, { wasm: wasm, signal: controller.signal }),
    ).rejects.toMatchObject({ code: "aborted", name: "AbortError" });
  });

  test("다른 코덱의 WASM은 코덱 식별자로 거부한다", async () => {
    const other = codecName === "mp3" ? "vorbis" : "mp3";
    await expect(loadAny(other, { wasm })).rejects.toMatchObject({
      code: "wasm-incompatible",
      message: `Loaded incorrect WASM for codec. JS expected ${other}, WASM is ${codecName}`,
    });
  });

  test.runIf(codecName === "opus")(
    "MIME이 같은 Vorbis의 WASM도 코덱 식별자로 거부한다",
    async () => {
      const vorbis = await readFile(new URL("../wasm/build/vorbis.wasm", import.meta.url));
      await expect(loadAny("opus", { wasm: vorbis })).rejects.toMatchObject({
        code: "wasm-incompatible",
        message: "Loaded incorrect WASM for codec. JS expected opus, WASM is vorbis",
      });
    },
  );

  test("ABI가 일치하면 다른 패키지 빌드의 WASM을 로드한다", async () => {
    const modified = Buffer.from(wasm);
    const versionOffset = modified.indexOf(`${name}-${version}`);
    expect(versionOffset).toBeGreaterThanOrEqual(0);
    modified[versionOffset] ^= 1;
    const codec = await loadAny(codecName, { wasm: modified });
    expect(codec.mimeType).toBe(mimeType);
  });

  test("초기 WASM 메모리를 초과하는 PCM도 인코딩한다", async () => {
    const codec = await loadAny(codecName, { wasm });
    const session = await codec.createSession(options);
    try {
      const input = new Float32Array(32 * 1024 * 256);
      expect(session.encode([input]).length + session.finish().tail.length).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });
});

describe("코덱 레지스트리", () => {
  test("loaders는 코덱 이름마다 loadCodec을 가진다", () => {
    expect(Object.keys(loaders).sort()).toEqual(["flac", "mp3", "opus", "vorbis"]);
  });
});

describe.each([
  ["vorbis", 44100],
  ["opus", 48000],
] as const)("종료 후 패치 (%s)", (codecName, sampleRate) => {
  test("패치를 만들지 않는 코덱은 finish가 빈 패치 목록을 반환한다", async () => {
    const codec = await loadAny(codecName);
    const session = await codec.createSession({ ...sessionOptions, sampleRate });
    session.encode([new Float32Array(sampleRate)]);
    expect(session.finish().patches).toEqual([]);
    session.dispose();
  });
});
