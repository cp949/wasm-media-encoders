import { commonFlags } from "../generated/layouts";
import { EncoderError } from "../errors";
import type { CodecInfo, EncoderSession, SessionOptions, WasmSource } from "../types";

export type FieldType = "u32" | "i32" | "f32";

/** `src/generated/layouts.ts`가 `codecs.json`에서 만드는 C `PARAMS` 배치. */
export interface ParamLayout {
  readonly size: number;
  /** C `params_schema()`와 같은 값. 필드 이름·순서·타입·enum 값의 해시다. */
  readonly schema: number;
  readonly fields: Readonly<Record<string, { readonly offset: number; readonly type: FieldType }>>;
}

/** 배치의 모든 필드에 숫자 값을 준다. 필드를 빼먹으면 컴파일 오류가 난다. */
export type ParamValues<Layout extends ParamLayout> = {
  [Field in keyof Layout["fields"]]: number;
};

/** 값을 배치대로 little-endian 바이트로 쓴다. */
export function writeParams<Layout extends ParamLayout>(
  layout: Layout,
  values: ParamValues<Layout>,
): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(layout.size));
  for (const [name, { offset, type }] of Object.entries(layout.fields)) {
    const value = (values as Record<string, number>)[name];
    if (type === "u32") view.setUint32(offset, value, true);
    else if (type === "i32") view.setInt32(offset, value, true);
    else view.setFloat32(offset, value, true);
  }
  return new Uint8Array(view.buffer);
}

/**
 * 코덱 정의. 생성된 `src/codecs/<코덱>.ts`가 메타데이터, 배치, 옵션 직렬화, 기본 WASM 로더를 모은다.
 * 코덱별 entry는 자기 코덱의 정의만 import한다.
 */
export interface CodecDefinition<Options> extends CodecOptionsModule<Options> {
  readonly info: CodecInfo;
  readonly layout: ParamLayout;
  /** 호출자가 `wasm`을 넘기지 않을 때만 호출한다. */
  loadDefaultWasm(): Promise<WasmSource>;
}

/** 코덱 옵션 module이 구현하는 interface. */
export interface CodecOptionsModule<Options> {
  /** 선택한 컨테이너가 WASM 출력과 다를 때만 세션을 감싼다. */
  wrapSession?(session: EncoderSession, options: SessionOptions & Options): EncoderSession;
  serialize(options: SessionOptions & Options): Uint8Array<ArrayBuffer>;
}

/** 모든 코덱이 공유하는 파라미터 앞부분(`COMMON_PARAMS`)을 검증해 값으로 만든다. */
export function commonParams(options: SessionOptions) {
  const { channels, sampleRate, patchable } = options;
  if (channels !== 1 && channels !== 2) {
    throw new EncoderError(
      "invalid-option",
      `Invalid channel count: ${channels}. Expected 1 or 2 channels.`,
    );
  }
  // 샘플레이트는 WASM 안에서 부호 있는 32비트 코덱 인자로 전달된다.
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > 0x7fffffff) {
    throw new EncoderError("invalid-option", `Invalid sample rate: ${sampleRate}`);
  }
  if (patchable !== undefined && typeof patchable !== "boolean") {
    throw new EncoderError("invalid-option", `Invalid patchable: ${patchable}`);
  }
  return {
    channelCount: channels,
    sampleRate,
    flags: patchable === false ? commonFlags.noPatches : 0,
  };
}
