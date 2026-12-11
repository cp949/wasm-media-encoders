import { encodeAudio } from "./encode-audio";
import { throwIfAborted } from "./errors";
import type { LoadedCodec, LoadOptions } from "./types";
import { loadModule } from "./wasm/load";
import type { CodecDefinition } from "./wasm/params";
import { checkCompatibility, instantiate, instantiateReady, openSession } from "./wasm/session";

/**
 * 코덱 옵션이 쓰면 안 되는 이름. `encodeAudio`·Worker 요청의 공통 필드와 겹치면 타입이 교차되거나
 * 값이 덮어써진다(Opus의 `signal`이 그랬다). 코덱 옵션 interface가 이 이름을 가지면 컴파일 오류가 난다.
 */
type ReservedOptionName =
  | "signal"
  | "onProgress"
  | "pcm"
  | "transfer"
  | "wasm"
  | "codec"
  | "channels"
  | "sampleRate"
  | "patchable";

/** 옵션이 예약 이름을 가지면 `never`가 되어 정의를 넘길 수 없다. */
type RejectReserved<Options> = [Extract<keyof Options, ReservedOptionName>] extends [never]
  ? unknown
  : never;

/**
 * 코덱 정의 하나로 `loadCodec`을 만든다. 모듈을 컴파일하고, 인스턴스를 하나 만들어
 * ABI·코덱·파라미터 배치를 검사한 뒤(검사한 인스턴스는 버린다) 핸들을 반환한다.
 * 이 함수는 다른 코덱의 정의를 import하지 않는다.
 */
export function makeLoadCodec<Options extends object>(
  definition: CodecDefinition<Options> & RejectReserved<Options>,
) {
  return async function loadCodec(options: LoadOptions = {}): Promise<LoadedCodec<Options>> {
    const source = options.wasm ?? (await definition.loadDefaultWasm());
    const module = await loadModule(source, options.signal);
    // 배치가 다른 WASM은 첫 세션이 아니라 로드에서 거부한다.
    checkCompatibility(await instantiate(module), {
      codecId: definition.info.name,
      layout: definition.layout,
    });
    throwIfAborted(options.signal);

    const codec: LoadedCodec<Options> = {
      ...definition.info,
      module,
      async createSession(sessionOptions) {
        // 옵션 오류를 인스턴스 생성 전에 거부한다.
        const params = definition.serialize(sessionOptions);
        const wasm = await instantiateReady(module);
        const session = openSession(wasm, {
          format: definition.info,
          channels: sessionOptions.channels,
          params,
        });
        return definition.wrapSession?.(session, sessionOptions) ?? session;
      },
      encodeAudio: (encodeOptions) => encodeAudio(codec, encodeOptions),
    };
    return codec;
  };
}

/** 코덱별 entry(`@cp949/wasm-media-encoders/mp3` 등)가 내보내는 `loadCodec`과 `codec`. */
export function makeCodecEntry<Options extends object>(
  definition: CodecDefinition<Options> & RejectReserved<Options>,
) {
  return { loadCodec: makeLoadCodec(definition), codec: definition.info };
}
