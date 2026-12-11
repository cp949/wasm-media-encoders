import { EncoderError } from "../errors";
import {
  enums,
  layouts,
  type OpusApplication,
  type OpusBitrateMode,
  type OpusSignal,
} from "../generated/layouts";
import { commonParams, writeParams, type CodecOptionsModule } from "../wasm/params";
import { wrapOpusWebm } from "./opus-webm";
import { resolveOggSerialNo, type OggOptions } from "./ogg-options";

export interface OpusOptions extends OggOptions {
  /** 기본 `ogg`. `webm`은 오디오 전용 WebM이며 `oggSerialNo`는 적용되지 않는다. */
  container?: "ogg" | "webm";
  /** 목표 비트레이트(bps). 6000~510000. 생략하면 채널당 48000bps다. */
  bitrate?: number;
  /** `audio`는 음악 등 일반 오디오, `voip`는 음성 통화에 맞춘다. 생략하면 `audio`다. */
  application?: OpusApplication;
  /** 인코더 복잡도. 0~10 정수이며 클수록 느리고 같은 비트레이트에서 품질이 좋다. 생략하면 10이다. */
  complexity?: number;
  /**
   * `cvbr`는 제한된 가변(순간 비트레이트 변동을 줄임), `vbr`는 제한 없는 가변, `cbr`는 고정 비트레이트다.
   * 생략하면 libopus 기본값인 `cvbr`이다.
   */
  bitrateMode?: OpusBitrateMode;
  /**
   * 신호 종류 힌트. `auto`는 libopus가 판단한다. 생략하면 `auto`다.
   * `encodeAudio`의 취소용 `signal`(`AbortSignal`)과 이름이 겹치지 않도록 `signalType`이다.
   */
  signalType?: OpusSignal;
}

// 허용하는 입력 샘플레이트 범위. libopus가 직접 받는 값(8/12/16/24/48 kHz)은 그대로 인코딩하고,
// 그 밖의 값은 C 래퍼가 48 kHz로 리샘플링한다.
const minSampleRate = 8000;
const maxSampleRate = 192000;
const minBitrate = 6000;
const maxBitrate = 510000;
const defaultBitratePerChannel = 48000;

const maxComplexity = 10;

// Object.hasOwn은 Chrome 93부터라 브라우저 하한(Chrome 75)에서 쓸 수 없다. toString 같은 상속 키를 거부하는 데 쓴다.
function hasOwn(object: object, key: string) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export const opusOptions: CodecOptionsModule<OpusOptions> = {
  wrapSession(session, options) {
    return options.container === "webm"
      ? wrapOpusWebm(session, options.patchable !== false)
      : session;
  },
  serialize(options) {
    if (
      options.container !== undefined &&
      options.container !== "ogg" &&
      options.container !== "webm"
    ) {
      throw new EncoderError("invalid-option", `Invalid Opus container: ${options.container}`);
    }
    const common = commonParams(options);
    const { channelCount, sampleRate } = common;
    if (sampleRate < minSampleRate || sampleRate > maxSampleRate) {
      throw new EncoderError(
        "invalid-option",
        `Invalid sample rate for Opus: ${sampleRate}. Expected ${minSampleRate} to ${maxSampleRate}.`,
      );
    }
    const bitrate = options.bitrate ?? defaultBitratePerChannel * channelCount;
    if (!Number.isInteger(bitrate) || bitrate < minBitrate || bitrate > maxBitrate) {
      throw new EncoderError("invalid-option", `Invalid Opus bitrate: ${bitrate}`);
    }
    // 타입 밖의 값은 JS 호출자에게서만 들어온다. enum 표는 생성 파일이 C 열거형과 같은 값으로 만든다.
    const application = options.application ?? "audio";
    if (!hasOwn(enums.opus.application, application)) {
      throw new EncoderError("invalid-option", `Invalid Opus application: ${application}`);
    }
    const complexity = options.complexity ?? maxComplexity;
    if (!Number.isInteger(complexity) || complexity < 0 || complexity > maxComplexity) {
      throw new EncoderError("invalid-option", `Invalid Opus complexity: ${complexity}`);
    }
    const bitrateMode = options.bitrateMode ?? "cvbr";
    if (!hasOwn(enums.opus.bitrateMode, bitrateMode)) {
      throw new EncoderError("invalid-option", `Invalid Opus bitrateMode: ${bitrateMode}`);
    }
    const signalType = options.signalType ?? "auto";
    if (!hasOwn(enums.opus.signal, signalType)) {
      throw new EncoderError("invalid-option", `Invalid Opus signalType: ${signalType}`);
    }

    return writeParams(layouts.opus, {
      ...common,
      bitrate,
      application: enums.opus.application[application],
      serialNo: options.container === "webm" ? 0 : resolveOggSerialNo(options.oggSerialNo),
      complexity,
      bitrateMode: enums.opus.bitrateMode[bitrateMode],
      signal: enums.opus.signal[signalType],
    });
  },
};
