import { concatBytes } from "../bytes";
import { EncoderError } from "../errors";
import type {
  AudioFormat,
  EncodedBytes,
  EncoderSession,
  FinishResult,
  OutputPatch,
} from "../types";
import type { ParamLayout } from "./params";

// C의 abi_version() 반환값과 일치해야 한다.
const wasmAbiVersion = 4;

// C 래퍼의 ENC_OUTPUT_ALLOCATION_FAILED 반환값과 일치해야 한다.
const outputAllocationFailed = -100;

/**
 * WASM 코덱이 사용하는 인코더 WASM의 export.
 * 실제 인스턴스와 테스트용 fake가 같은 모양으로 이 seam에 들어온다.
 */
export type WasmEncoderExports = {
  enc_init(params: number): number;
  enc_encode(cfg: number, num_samples: number): number;
  enc_flush(cfg: number): number;
  enc_free(cfg: number): void;
  enc_get_pcm(cfg: number, num_samples: number): number;
  enc_get_out_buf(cfg: number): number;
  enc_patch_size(cfg: number): number;
  enc_get_patches(cfg: number): number;
  abi_version?(): number;
  codec_id(): number;
  params_size?(): number;
  params_schema?(): number;
  malloc(size: number): number;
  free(ptr: number): void;
  memory: WebAssembly.Memory;
  _initialize(): void;
};

/**
 * WASM에 한 번에 넣는 최대 PCM 프레임 수.
 * C의 PCM·출력 버퍼는 한 번에 받은 프레임 수만큼 커지고 세션이 끝날 때까지 줄지 않는다.
 * `encode()`는 긴 입력을 이 단위로 나눠 WASM 메모리 증가를 입력 길이와 무관하게 묶는다.
 */
export const maxPcmBlockFrames = 16384;

/**
 * PCM 채널 수와 길이를 검사하고 프레임 수를 반환한다.
 * WASM 코덱은 이 검사를 통과한 입력만 WASM 메모리에 복사한다.
 */
export function getFrameCount(pcm: readonly Float32Array[], channels: number): number {
  if (pcm.length !== channels) {
    throw new EncoderError(
      "invalid-pcm",
      `Invalid PCM channel count: ${pcm.length}. Expected: ${channels}.`,
    );
  }
  const frames = pcm[0]?.length;
  if (frames === undefined) {
    throw new EncoderError("invalid-pcm", "PCM channels must have the same length");
  }
  for (const channel of pcm) {
    if (!channel || channel.length !== frames) {
      throw new EncoderError("invalid-pcm", "PCM channels must have the same length");
    }
  }
  return frames;
}

/** 인코더가 호출하는 import. WASM 파일마다 같다. */
function createImports(): WebAssembly.Imports {
  return {
    wasi_snapshot_preview1: {
      // 인코더는 표준 입출력과 파일을 열지 않으므로 WASI의 EBADF를 반환한다.
      fd_write: () => 8,
      // libFLAC의 finish()가 FILE 닫기 경로를 참조해 flac.wasm에 남는 import다. 호출되지 않는다.
      fd_close: () => 8,
      fd_seek: () => 8,
      fd_read: () => 8,
      proc_exit: (code: number) => {
        throw new Error(`fatal error exit(${code})`);
      },
    },
    env: { emscripten_notify_memory_growth: () => {} },
  };
}

/**
 * 컴파일된 모듈에서 인스턴스를 만든다. 초기화(`_initialize`)는 호출자가 한다.
 * ABI를 확인하기 전에는 초기화하지 않아야 하므로 `checkCompatibility`가 그 순서를 지킨다.
 * 동기 `new WebAssembly.Instance`는 Chromium 75·84의 메인 스레드가 4 KB 초과 모듈에서 거부하므로
 * 비동기 `WebAssembly.instantiate`를 쓴다.
 */
export async function instantiate(module: WebAssembly.Module): Promise<WasmEncoderExports> {
  let instance: WebAssembly.Instance;
  try {
    instance = await WebAssembly.instantiate(module, createImports());
  } catch (error) {
    // 이 로더가 주는 import와 다른 import를 요구하는 모듈이다.
    throw new EncoderError("wasm-incompatible", "Failed to instantiate WASM module", {
      cause: error,
    });
  }
  return instance.exports as unknown as WasmEncoderExports;
}

/** 호환성 검사를 통과한 모듈의 새 인스턴스를 만들고 Emscripten을 초기화한다. */
export async function instantiateReady(module: WebAssembly.Module): Promise<WasmEncoderExports> {
  const wasm = await instantiate(module);
  wasm._initialize();
  return wasm;
}

// 메모리가 커지면 이전 ArrayBuffer가 분리되므로 view는 사용할 때마다 새로 만든다.
function bytesAt(wasm: WasmEncoderExports, ptr: number, length?: number): Uint8Array {
  return new Uint8Array(wasm.memory.buffer, ptr, length);
}

function readString(wasm: WasmEncoderExports, ptr: number): string {
  const buf = bytesAt(wasm, ptr);
  return String.fromCharCode(...buf.slice(0, buf.indexOf(0)));
}

/**
 * 인스턴스가 JS의 기대와 맞는지 검사한다. 맞지 않으면 `wasm-incompatible`로 던진다.
 *
 * 순서: ABI 버전 → `_initialize` → 코덱 식별자 → 파라미터 크기 → 파라미터 스키마.
 * ABI가 다른 모듈은 초기화 루틴도 다를 수 있어 초기화 전에 거부한다. `enc_init`보다 앞서므로
 * 배치가 다른 WASM이 크기가 다른 구조체를 읽거나 쓰는 경로가 생기지 않는다.
 * 크기만으로는 같은 크기의 필드 재배치를 잡지 못하므로 스키마 해시를 함께 본다.
 */
export function checkCompatibility(
  wasm: WasmEncoderExports,
  expected: { codecId: string; layout: ParamLayout },
): void {
  const abiVersion = typeof wasm.abi_version === "function" ? wasm.abi_version() : undefined;
  if (abiVersion !== wasmAbiVersion) {
    throw new EncoderError(
      "wasm-incompatible",
      `WASM ABI version mismatch. Expected: ${wasmAbiVersion}. Loaded: ${abiVersion ?? "missing"}`,
    );
  }
  wasm._initialize();
  const codecId = readString(wasm, wasm.codec_id());
  if (codecId !== expected.codecId) {
    throw new EncoderError(
      "wasm-incompatible",
      `Loaded incorrect WASM for codec. JS expected ${expected.codecId}, WASM is ${codecId}`,
    );
  }
  const size = wasm.params_size?.();
  if (size !== expected.layout.size) {
    throw new EncoderError(
      "wasm-incompatible",
      `WASM parameter size mismatch. JS expected ${expected.layout.size} bytes, WASM has ${size ?? "missing"}`,
    );
  }
  const schema = wasm.params_schema?.();
  // C는 uint32_t를 반환하지만 JS의 WASM i32는 부호가 있으므로 부호 없는 값으로 맞춘다.
  if (schema === undefined || schema >>> 0 !== expected.layout.schema) {
    throw new EncoderError(
      "wasm-incompatible",
      `WASM parameter schema mismatch. JS expected 0x${expected.layout.schema.toString(16)}, WASM has ${
        schema === undefined ? "missing" : "0x" + (schema >>> 0).toString(16)
      }`,
    );
  }
}

export interface SessionInit {
  format: AudioFormat;
  channels: number;
  /** 코덱별 C 파라미터 구조체의 바이트. */
  params: Uint8Array;
}

/**
 * 초기화·검사를 마친 WASM 인스턴스에서 인코더 하나를 열고 인코딩 세션으로 반환한다.
 * 세션이 반환하는 바이트는 WASM 메모리에서 복사한 것이다.
 * PCM 형식 오류 뒤에는 다시 쓸 수 있고, WASM 오류 뒤에는 해제만 할 수 있다.
 */
export function openSession(wasm: WasmEncoderExports, init: SessionInit): EncoderSession {
  const { format, channels, params } = init;

  const paramAlloc = wasm.malloc(params.byteLength);
  if (!paramAlloc) {
    throw new EncoderError("out-of-memory", "Failed to allocate parameter buffer");
  }
  let ref: number;
  try {
    bytesAt(wasm, paramAlloc, params.byteLength).set(params);
    ref = wasm.enc_init(paramAlloc);
    if (!ref) {
      throw new EncoderError(
        "encoder-init-failed",
        "Encoder initialization failed. Check the sample rate, channel count and codec options.",
      );
    }
  } finally {
    wasm.free(paramAlloc);
  }

  // 해제 뒤에는 인스턴스 참조를 끊어, 호출자가 세션을 들고 있어도 WASM 메모리를 회수할 수 있게 한다.
  let active: WasmEncoderExports | undefined = wasm;
  let state: "open" | "finished" | "failed" = "open";
  // 패치 위치의 상한. encode()와 finish()가 반환한 바이트 수의 합이다.
  let emittedBytes = 0;

  function requireOpen(): WasmEncoderExports {
    if (!active) throw new EncoderError("invalid-state", "Encoder session is disposed");
    if (state !== "open") throw new EncoderError("invalid-state", `Encoder session is ${state}`);
    return active;
  }

  // 출력 버퍼는 다음 enc_encode·enc_flush에서 재사용되므로 반환 전에 복사한다.
  function readOutput(wasm: WasmEncoderExports, size: number): EncodedBytes {
    if (size === outputAllocationFailed) {
      throw new EncoderError("out-of-memory", "Output buffer allocation failed");
    }
    if (size < 0) {
      throw new EncoderError(
        "encode-failed",
        `Encoder failed while processing audio (native code ${size})`,
        {
          nativeCode: size,
        },
      );
    }
    return bytesAt(wasm, wasm.enc_get_out_buf(ref), size).slice();
  }

  // enc_flush 직후 패치 블롭을 복사한다. 블롭이 어긋나거나 이미 내보낸 범위를 벗어나면 거부한다.
  function readPatches(wasm: WasmEncoderExports): OutputPatch[] {
    const size = wasm.enc_patch_size(ref);
    if (size < 0) {
      throw new EncoderError(
        "invalid-patch",
        `Failed to read encoder patches (native code ${size})`,
        {
          nativeCode: size,
        },
      );
    }
    if (size === 0) return [];
    const blob = bytesAt(wasm, wasm.enc_get_patches(ref), size);
    const view = new DataView(blob.buffer, blob.byteOffset, size);
    const patches: OutputPatch[] = [];
    let position = 0;
    while (position < size) {
      if (size - position < 8) {
        throw new EncoderError("invalid-patch", "Invalid encoder patch: truncated header");
      }
      const offset = view.getUint32(position, true);
      const length = view.getUint32(position + 4, true);
      position += 8;
      if (length > size - position) {
        throw new EncoderError("invalid-patch", "Invalid encoder patch: truncated data");
      }
      if (offset + length > emittedBytes) {
        throw new EncoderError(
          "invalid-patch",
          `Invalid encoder patch: offset ${offset}, length ${length}, output length ${emittedBytes}`,
        );
      }
      patches.push({ offset, bytes: blob.slice(position, position + length) });
      position += length;
    }
    return patches;
  }

  // frames는 maxPcmBlockFrames 이하여야 한다. 그래야 C 버퍼가 그 크기를 넘지 않는다.
  function encodeBlock(
    wasm: WasmEncoderExports,
    pcm: readonly Float32Array[],
    frames: number,
  ): EncodedBytes {
    const pcmPtr = wasm.enc_get_pcm(ref, frames);
    if (!pcmPtr) {
      throw new EncoderError("out-of-memory", "PCM buffer allocation failed");
    }
    // enc_get_pcm은 채널 수만큼의 Float32 버퍼 포인터 배열을 반환한다.
    const channelPointers = new Int32Array(wasm.memory.buffer, pcmPtr, channels);
    pcm.forEach((channel, index) => {
      new Float32Array(wasm.memory.buffer, channelPointers[index], frames).set(channel);
    });
    return readOutput(wasm, wasm.enc_encode(ref, frames));
  }

  return {
    mimeType: format.mimeType,
    mimeTypeWithCodecs: format.mimeTypeWithCodecs,
    extension: format.extension,
    encode(pcm) {
      const wasm = requireOpen();
      const frames = getFrameCount(pcm, channels);
      if (frames === 0) return new Uint8Array(0);

      try {
        const outputs: EncodedBytes[] = [];
        for (let offset = 0; offset < frames; offset += maxPcmBlockFrames) {
          const end = Math.min(offset + maxPcmBlockFrames, frames);
          const block = end - offset === frames ? pcm : pcm.map((c) => c.subarray(offset, end));
          outputs.push(encodeBlock(wasm, block, end - offset));
        }
        const output = concatBytes(outputs);
        emittedBytes += output.byteLength;
        return output;
      } catch (error) {
        state = "failed";
        throw error;
      }
    },
    finish(): FinishResult {
      const wasm = requireOpen();
      try {
        const tail = readOutput(wasm, wasm.enc_flush(ref));
        emittedBytes += tail.byteLength;
        const patches = readPatches(wasm);
        state = "finished";
        return { tail, patches };
      } catch (error) {
        state = "failed";
        throw error;
      }
    },
    dispose() {
      const wasm = active;
      active = undefined;
      wasm?.enc_free(ref);
    },
  };
}
