import { describe, expect, test } from "vitest";
import { checkCompatibility, maxPcmBlockFrames, openSession } from "../wasm/session";
import { layouts } from "../generated/layouts";
import { createFakeWasm, fakeEncoderRef, patchBlob } from "./fakeWasm";

const params = Uint8Array.of(1, 0, 0, 0, 0x44, 0xac, 0, 0);
const format = {
  mimeType: "audio/mpeg",
  mimeTypeWithCodecs: "audio/mpeg",
  extension: "mp3",
};

function open(channels = 1) {
  const fake = createFakeWasm();
  return { ...fake, open: () => openSession(fake.exports, { format, channels, params }) };
}

const pcm = [new Float32Array(4)];

describe("WASM 호환성 검사", () => {
  const expected = { codecId: "mp3", layout: layouts.mp3 };

  test("일치하는 WASM은 통과한다", () => {
    expect(() => checkCompatibility(createFakeWasm().exports, expected)).not.toThrow();
  });

  test("다른 ABI 버전은 wasm-incompatible로 거부한다", () => {
    const { exports } = createFakeWasm("mp3", { abiVersion: 3 });
    expect(() => checkCompatibility(exports, expected)).toThrowError(
      expect.objectContaining({
        code: "wasm-incompatible",
        message: "WASM ABI version mismatch. Expected: 4. Loaded: 3",
      }),
    );
  });

  test("코덱 식별자가 다른 WASM은 인코더를 초기화하기 전에 거부한다", () => {
    const fake = createFakeWasm("opus");
    expect(() => checkCompatibility(fake.exports, expected)).toThrowError(
      expect.objectContaining({
        code: "wasm-incompatible",
        message: "Loaded incorrect WASM for codec. JS expected mp3, WASM is opus",
      }),
    );
    expect(fake.exports.enc_init).not.toHaveBeenCalled();
  });

  test("파라미터 구조체 크기가 다르면 거부한다", () => {
    const { exports } = createFakeWasm("mp3", { paramsSize: layouts.mp3.size + 4 });
    expect(() => checkCompatibility(exports, expected)).toThrowError(
      expect.objectContaining({
        code: "wasm-incompatible",
        message: `WASM parameter size mismatch. JS expected ${layouts.mp3.size} bytes, WASM has ${layouts.mp3.size + 4}`,
      }),
    );
  });

  test("크기가 같아도 스키마 해시가 다르면 거부한다", () => {
    const { exports } = createFakeWasm("mp3", { paramsSchema: layouts.mp3.schema ^ 1 });
    expect(() => checkCompatibility(exports, expected)).toThrowError(
      expect.objectContaining({
        code: "wasm-incompatible",
        message: expect.stringContaining("WASM parameter schema mismatch"),
      }),
    );
  });

  test("params_size가 없는 WASM은 거부한다", () => {
    const { exports } = createFakeWasm();
    delete (exports as { params_size?: unknown }).params_size;
    expect(() => checkCompatibility(exports, expected)).toThrowError(
      expect.objectContaining({ message: expect.stringContaining("WASM has missing") }),
    );
  });
});

describe("WASM 세션 초기화 실패", () => {
  test("파라미터 버퍼를 할당하지 못하면 인코더를 초기화하지 않는다", () => {
    const { exports, open: openIt } = open();
    exports.malloc.mockReturnValueOnce(0);

    expect(openIt).toThrowError(expect.objectContaining({ code: "out-of-memory" }));
    expect(exports.enc_init).not.toHaveBeenCalled();
  });

  test("인코더 초기화가 실패해도 파라미터 메모리를 해제한다", () => {
    const { exports, open: openIt } = open();
    exports.enc_init.mockReturnValueOnce(0);

    expect(openIt).toThrowError(expect.objectContaining({ code: "encoder-init-failed" }));
    const paramPtr = exports.enc_init.mock.calls[0][0];
    expect(exports.free).toHaveBeenCalledWith(paramPtr);
  });
});

describe("WASM 세션 인코딩 실패", () => {
  test("PCM 버퍼를 할당하지 못하면 세션이 failed가 된다", () => {
    const { exports, open: openIt } = open();
    const session = openIt();
    exports.enc_get_pcm.mockReturnValueOnce(0);

    expect(() => session.encode(pcm)).toThrowError(
      expect.objectContaining({ code: "out-of-memory", message: "PCM buffer allocation failed" }),
    );
    expect(exports.enc_encode).not.toHaveBeenCalled();
    expect(() => session.encode(pcm)).toThrowError(
      expect.objectContaining({ code: "invalid-state", message: "Encoder session is failed" }),
    );
    expect(() => session.finish()).toThrowError(expect.objectContaining({ code: "invalid-state" }));
  });

  test("출력 버퍼 할당 실패 코드를 out-of-memory로 바꾸고 세션이 failed가 된다", () => {
    const { exports, open: openIt } = open();
    const session = openIt();
    exports.enc_encode.mockReturnValueOnce(-100);

    expect(() => session.encode(pcm)).toThrowError(
      expect.objectContaining({ code: "out-of-memory" }),
    );
    expect(() => session.encode(pcm)).toThrowError(/failed/);
  });

  test("인코더의 음수 반환값을 nativeCode와 함께 encode-failed로 바꾸고 세션이 failed가 된다", () => {
    const { exports, open: openIt } = open();
    const session = openIt();
    exports.enc_encode.mockReturnValueOnce(-1);

    expect(() => session.encode(pcm)).toThrowError(
      expect.objectContaining({ code: "encode-failed", nativeCode: -1, recoverable: false }),
    );
    expect(() => session.finish()).toThrowError(/failed/);
  });

  test("종료 중 인코더가 실패하면 세션이 failed가 되고 해제는 한 번만 한다", () => {
    const { exports, open: openIt } = open();
    const session = openIt();
    exports.enc_flush.mockReturnValueOnce(-1);

    expect(() => session.finish()).toThrowError(
      expect.objectContaining({ code: "encode-failed", nativeCode: -1 }),
    );
    expect(() => session.finish()).toThrow("Encoder session is failed");
    expect(() => session.encode(pcm)).toThrow("Encoder session is failed");
    session.dispose();
    session.dispose();
    expect(exports.enc_free).toHaveBeenCalledTimes(1);
    expect(exports.enc_free).toHaveBeenCalledWith(fakeEncoderRef);
  });

  test("긴 PCM을 나눠 쓰는 도중 인코더가 실패하면 세션이 failed가 된다", () => {
    const { exports, open: openIt } = open();
    const session = openIt();
    exports.enc_encode.mockReturnValueOnce(3).mockReturnValueOnce(-1);

    expect(() => session.encode([new Float32Array(maxPcmBlockFrames + 1)])).toThrowError(
      expect.objectContaining({ code: "encode-failed" }),
    );
    expect(exports.enc_encode).toHaveBeenCalledTimes(2);
    expect(() => session.encode([new Float32Array(1)])).toThrow("Encoder session is failed");
  });
});

describe("WASM 세션 입력과 출력", () => {
  test("채널 수가 틀린 PCM은 WASM 메모리를 건드리지 않고 다시 쓸 수 있다", () => {
    const { exports, open: openIt } = open(2);
    const session = openIt();
    const left = Float32Array.of(0.25, -0.5);
    const right = Float32Array.of(0.75, 1);

    expect(() => session.encode([left])).toThrowError(
      expect.objectContaining({ code: "invalid-pcm", recoverable: true }),
    );
    expect(exports.enc_get_pcm).not.toHaveBeenCalled();

    expect(session.encode([left, right])).toEqual(Uint8Array.of(1, 2, 3));
    expect(exports.enc_encode).toHaveBeenCalledWith(fakeEncoderRef, 2);
    const pointers = new Int32Array(
      exports.memory.buffer,
      exports.enc_get_pcm.mock.results[0].value as number,
      2,
    );
    expect(new Float32Array(exports.memory.buffer, pointers[0], 2)).toEqual(left);
    expect(new Float32Array(exports.memory.buffer, pointers[1], 2)).toEqual(right);
  });

  test("채널 길이가 다른 PCM은 invalid-pcm으로 거부한다", () => {
    const session = open(2).open();
    expect(() => session.encode([new Float32Array(2), new Float32Array(1)])).toThrowError(
      expect.objectContaining({ code: "invalid-pcm" }),
    );
  });

  test("반환한 출력은 WASM 출력 버퍼가 재사용돼도 바뀌지 않는다", () => {
    const { open: openIt, overwriteOutput } = open();
    const session = openIt();

    const chunk = session.encode(pcm);
    overwriteOutput([7, 7, 7]);

    expect(chunk).toEqual(Uint8Array.of(1, 2, 3));
    expect(chunk.buffer.byteLength).toBe(3);
  });

  test("긴 PCM은 블록 상한 단위로 나눠 WASM에 넣고 출력을 순서대로 합친다", () => {
    const { exports, open: openIt, overwriteOutput } = open();
    const session = openIt();
    const input = Float32Array.from({ length: maxPcmBlockFrames * 2 + 5 }, (_, i) => i);
    let call = 0;
    exports.enc_encode.mockImplementation(() => {
      call++;
      overwriteOutput([call, call]);
      return 2;
    });

    expect(session.encode([input])).toEqual(Uint8Array.of(1, 1, 2, 2, 3, 3));
    expect(exports.enc_get_pcm.mock.calls.map(([, frames]) => frames)).toEqual([
      maxPcmBlockFrames,
      maxPcmBlockFrames,
      5,
    ]);
    const lastPointers = new Int32Array(
      exports.memory.buffer,
      exports.enc_get_pcm.mock.results[2].value as number,
      1,
    );
    expect(new Float32Array(exports.memory.buffer, lastPointers[0], 5)).toEqual(
      input.subarray(maxPcmBlockFrames * 2),
    );
  });

  test("finish 뒤 추가 인코딩과 중복 finish는 invalid-state로 거부한다", () => {
    const session = open().open();
    session.finish();
    expect(() => session.encode(pcm)).toThrowError(
      expect.objectContaining({ code: "invalid-state", message: "Encoder session is finished" }),
    );
    expect(() => session.finish()).toThrowError(expect.objectContaining({ code: "invalid-state" }));
  });

  test("해제한 세션은 disposed 상태로 거부하고 해제는 한 번만 한다", () => {
    const { exports, open: openIt } = open();
    const session = openIt();
    session.dispose();
    session.dispose();
    expect(() => session.encode(pcm)).toThrow("Encoder session is disposed");
    expect(() => session.finish()).toThrow("Encoder session is disposed");
    expect(exports.enc_free).toHaveBeenCalledTimes(1);
  });
});

describe("종료 후 패치", () => {
  // 가짜 WASM은 encode()마다 3바이트, finish()에서 1바이트를 낸다.
  test("패치가 없으면 빈 목록을 반환한다", () => {
    const session = open().open();
    session.encode(pcm);
    expect(session.finish().patches).toEqual([]);
  });

  test("블롭을 복사해 offset과 바이트를 돌려준다", () => {
    const { open: openIt, setPatchBlob } = open();
    const session = openIt();
    session.encode(pcm);
    // 총 출력은 3 + 1 = 4바이트다. finish()가 enc_flush 직후 블롭을 읽는다.
    setPatchBlob(
      patchBlob([
        { offset: 0, bytes: [7, 8] },
        { offset: 3, bytes: [5] },
      ]),
    );
    const { patches } = session.finish();
    expect(patches.map(({ offset, bytes }) => [offset, [...bytes]])).toEqual([
      [0, [7, 8]],
      [3, [5]],
    ]);

    // 블롭이 재사용돼도 반환한 바이트는 영향을 받지 않는다.
    setPatchBlob(patchBlob([{ offset: 0, bytes: [0, 0] }]));
    session.dispose();
    expect([...patches[0].bytes]).toEqual([7, 8]);
  });

  test("encode 청크를 이은 길이를 패치 위치의 상한으로 삼는다", () => {
    const { open: openIt, setPatchBlob } = open();
    const session = openIt();
    session.encode(pcm);
    session.encode(pcm);
    // 총 출력은 3 + 3 + 1 = 7바이트다. 끝까지 닿는 패치는 허용한다.
    setPatchBlob(patchBlob([{ offset: 5, bytes: [1, 2] }]));
    expect(session.finish().patches).toHaveLength(1);

    const over = openIt();
    over.encode(pcm);
    over.encode(pcm);
    setPatchBlob(patchBlob([{ offset: 6, bytes: [1, 2] }]));
    expect(() => over.finish()).toThrowError(
      expect.objectContaining({
        code: "invalid-patch",
        message: "Invalid encoder patch: offset 6, length 2, output length 7",
      }),
    );
    expect(() => over.finish()).toThrow("Encoder session is failed");
  });

  test.each([
    ["헤더가 8바이트보다 짧은 블롭", [1, 0, 0, 0, 1, 0, 0], "truncated header"],
    ["데이터가 선언한 길이보다 짧은 블롭", [0, 0, 0, 0, 4, 0, 0, 0, 1, 2], "truncated data"],
  ])("%s을 거부한다", (_name, blob, message) => {
    const { open: openIt, setPatchBlob } = open();
    const session = openIt();
    session.encode(pcm);
    setPatchBlob(blob);
    expect(() => session.finish()).toThrowError(
      expect.objectContaining({
        code: "invalid-patch",
        message: `Invalid encoder patch: ${message}`,
      }),
    );
  });

  test("enc_patch_size가 음수이면 nativeCode와 함께 invalid-patch로 거부한다", () => {
    const { open: openIt, exports } = open();
    const session = openIt();
    session.encode(pcm);
    exports.enc_patch_size.mockReturnValueOnce(-100);
    expect(() => session.finish()).toThrowError(
      expect.objectContaining({ code: "invalid-patch", nativeCode: -100 }),
    );
  });
});
