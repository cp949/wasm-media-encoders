import { vi, type Mock } from "vitest";
import { layouts } from "../generated/layouts";
import type { WasmEncoderExports } from "../wasm/session";

export const fakeEncoderRef = 16;

// 선언 생성 단계가 테스트 파일도 처리하므로 vitest 내부 타입에 기대지 않도록 반환 타입을 명시한다.
type FakeExports = {
  [K in keyof WasmEncoderExports]-?: NonNullable<WasmEncoderExports[K]> extends (
    ...args: infer A
  ) => infer R
    ? Mock<(...args: A) => R>
    : WasmEncoderExports[K];
};

export interface FakeWasm {
  exports: FakeExports;
  /** 다음 인코딩 호출이 출력 버퍼를 재사용하는 상황을 만든다. */
  overwriteOutput(bytes: ArrayLike<number>): void;
  /** enc_flush 뒤의 패치 블롭을 원본 바이트 그대로 지정한다. 형식을 어긋나게 만드는 테스트에도 쓴다. */
  setPatchBlob(bytes: ArrayLike<number>): void;
}

/** 패치 목록을 C 래퍼가 만드는 블롭 형식(offset u32 LE, length u32 LE, 바이트)으로 직렬화한다. */
export function patchBlob(
  patches: readonly { offset: number; bytes: ArrayLike<number> }[],
): number[] {
  return patches.flatMap(({ offset, bytes }) => {
    const header = new Uint8Array(8);
    new DataView(header.buffer).setUint32(0, offset, true);
    new DataView(header.buffer).setUint32(4, bytes.length, true);
    return [...header, ...Array.from(bytes)];
  });
}

/**
 * 실제 인코더 WASM과 같은 모양의 export를 만든다.
 * 메모리는 실제 `WebAssembly.Memory`를 쓰고, 할당은 해제 없이 앞으로만 진행하며 필요하면 메모리를 늘린다.
 * 반환값을 바꿔 할당 실패와 오류 코드를 주입한다.
 */
export function createFakeWasm(
  codecId: keyof typeof layouts = "mp3",
  overrides: { abiVersion?: number; paramsSize?: number; paramsSchema?: number } = {},
): FakeWasm {
  const layout = layouts[codecId];
  const memory = new WebAssembly.Memory({ initial: 1 });
  let heap = 64;
  const writeBytes = (ptr: number, bytes: ArrayLike<number>) =>
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);

  // 실제 WASM처럼 힙이 모자라면 메모리를 늘린다. 이때 이전 ArrayBuffer는 분리된다.
  const malloc = vi.fn((size: number) => {
    const ptr = heap;
    heap += Math.ceil(size / 8) * 8;
    const missing = heap - memory.buffer.byteLength;
    if (missing > 0) memory.grow(Math.ceil(missing / 65536));
    return ptr;
  });
  const codecIdPtr = malloc(codecId.length + 1);
  writeBytes(codecIdPtr, [...Array.from(codecId, (char) => char.charCodeAt(0)), 0]);
  const outBuf = malloc(256);
  const patchBuf = malloc(256);
  let patchSize = 0;

  const exports: FakeExports = {
    memory,
    _initialize: vi.fn(() => {}),
    abi_version: vi.fn(() => overrides.abiVersion ?? 4),
    codec_id: vi.fn(() => codecIdPtr),
    params_size: vi.fn(() => overrides.paramsSize ?? layout.size),
    // C의 uint32_t를 JS의 부호 있는 i32로 돌려주는 것과 같게 만든다.
    params_schema: vi.fn(() => (overrides.paramsSchema ?? layout.schema) | 0),
    malloc,
    free: vi.fn((_ptr: number) => {}),
    enc_init: vi.fn((_params: number) => fakeEncoderRef),
    // 실제 C 래퍼처럼 채널 포인터 배열 뒤에 채널별 Float32 버퍼를 둔다.
    enc_get_pcm: vi.fn((_ref: number, frames: number) => {
      const pointers = malloc(8);
      const left = malloc(frames * 4);
      const right = malloc(frames * 4);
      new Int32Array(memory.buffer, pointers, 2).set([left, right]);
      return pointers;
    }),
    enc_encode: vi.fn((_ref: number, _frames: number) => {
      writeBytes(outBuf, [1, 2, 3]);
      return 3;
    }),
    enc_flush: vi.fn((_ref: number) => {
      writeBytes(outBuf, [9]);
      return 1;
    }),
    enc_get_out_buf: vi.fn((_ref: number) => outBuf),
    enc_patch_size: vi.fn((_ref: number) => patchSize),
    enc_get_patches: vi.fn((_ref: number) => patchBuf),
    enc_free: vi.fn((_ref: number) => {}),
  };

  return {
    exports,
    overwriteOutput: (bytes) => writeBytes(outBuf, bytes),
    setPatchBlob(bytes) {
      writeBytes(patchBuf, bytes);
      patchSize = bytes.length;
    },
  };
}
