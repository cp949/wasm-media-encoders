// 코덱별 옵션 화면. 라이브러리 옵션 타입과 맞물려 선택지가 빠지면 컴파일 오류가 나게 한다.
//
// - 선택지(enum, CBR 비트레이트)는 `Record<타입, string>`으로 적어 누락과 오타를 컴파일러가 잡는다.
// - 숫자 범위는 안내용 사본이다. 범위 밖 값도 막지 않고 라이브러리의 `invalid-option`이 최종 판정한다.
// - 초깃값은 라이브러리 기본값과 같다. 같은지는 scripts/test-browser-floor.mjs가 기본 변환의 출력
//   크기를 라이브러리 기본 호출과 비교해 확인한다.
// - `outputSampleRate`, `oggSerialNo`, `patchable`은 노출하지 않는다.
import type { CodecOptionsMap, Mp3RateControl } from "@cp949/wasm-media-encoders";
import type { CodecName } from "@cp949/wasm-media-encoders/codecs";
import { numberField, selectField } from "./fields";
import { labels } from "./formats";

type Mp3Mode = Mp3RateControl["mode"];
type Mp3CbrKbps = Extract<Mp3RateControl, { mode: "cbr" }>["kbps"];
type OpusOptions = CodecOptionsMap["opus"];
type FlacOptions = CodecOptionsMap["flac"];

interface Panel<Name extends CodecName> {
  fields: readonly HTMLElement[];
  read(): CodecOptionsMap[Name];
}

/** 값이 없는(빈 칸) 옵션은 객체에서 빼서 라이브러리 기본값이 적용되게 한다. */
function defined<T extends object>(options: T): T {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as T;
}

function mp3Panel(): Panel<"mp3"> {
  const mode = selectField<Mp3Mode>({
    id: "opt-mp3-mode",
    label: "비트레이트 방식",
    choices: { vbr: "VBR (가변)", cbr: "CBR (고정)" },
    initial: "vbr",
  });
  const kbps = selectField<Mp3CbrKbps>({
    id: "opt-mp3-kbps",
    label: "CBR 비트레이트",
    choices: {
      8: "8 kbps",
      16: "16 kbps",
      24: "24 kbps",
      32: "32 kbps",
      40: "40 kbps",
      48: "48 kbps",
      64: "64 kbps",
      80: "80 kbps",
      96: "96 kbps",
      112: "112 kbps",
      128: "128 kbps",
      160: "160 kbps",
      192: "192 kbps",
      224: "224 kbps",
      256: "256 kbps",
      320: "320 kbps",
    },
    initial: 128,
  });
  const quality = numberField({
    id: "opt-mp3-quality",
    label: "VBR 품질",
    hint: "0 이상 10 미만. 값이 낮을수록 품질이 높습니다. 기본값은 4입니다.",
    min: 0,
    max: 10,
    maxExclusive: true,
    step: "any",
    initial: 4,
  });
  // 방식에 해당하지 않는 칸은 접어 탭 순서와 보조 기술에서 뺀다.
  const sync = () => {
    const cbr = mode.read() === "cbr";
    kbps.root.hidden = !cbr;
    quality.root.hidden = cbr;
  };
  mode.control.addEventListener("change", sync);
  sync();

  return {
    fields: [mode.root, kbps.root, quality.root],
    read() {
      if (mode.read() === "cbr") return { rateControl: { mode: "cbr", kbps: kbps.read() } };
      const value = quality.read();
      return value === undefined ? {} : { rateControl: { mode: "vbr", quality: value } };
    },
  };
}

function vorbisPanel(): Panel<"vorbis"> {
  const quality = numberField({
    id: "opt-vorbis-quality",
    label: "VBR 품질",
    hint: "-1 이상 10 이하. 값이 높을수록 품질이 높습니다. 기본값은 3입니다.",
    min: -1,
    max: 10,
    step: "any",
    initial: 3,
  });
  return {
    fields: [quality.root],
    read: () => defined({ vbrQuality: quality.read() }),
  };
}

function opusPanel(): Panel<"opus"> {
  const bitrate = numberField({
    id: "opt-opus-bitrate",
    label: "비트레이트 (bps)",
    hint: "6000 이상 510000 이하의 정수. 비우면 채널당 48000 bps를 씁니다.",
    min: 6000,
    max: 510000,
    step: "1",
    placeholder: "자동",
  });
  const mode = selectField<NonNullable<OpusOptions["bitrateMode"]>>({
    id: "opt-opus-bitrate-mode",
    label: "비트레이트 방식",
    choices: { cvbr: "제한된 가변 (CVBR)", vbr: "가변 (VBR)", cbr: "고정 (CBR)" },
    initial: "cvbr",
  });
  const application = selectField<NonNullable<OpusOptions["application"]>>({
    id: "opt-opus-application",
    label: "용도",
    choices: { audio: "음악·일반 오디오", voip: "음성 통화" },
    initial: "audio",
  });
  const signalType = selectField<NonNullable<OpusOptions["signalType"]>>({
    id: "opt-opus-signal-type",
    label: "신호 종류",
    choices: { auto: "자동", voice: "음성", music: "음악" },
    initial: "auto",
  });
  const complexity = numberField({
    id: "opt-opus-complexity",
    label: "복잡도",
    hint: "0 이상 10 이하의 정수. 클수록 느리고 같은 비트레이트에서 품질이 좋습니다. 기본값은 10입니다.",
    min: 0,
    max: 10,
    step: "1",
    initial: 10,
  });
  return {
    fields: [bitrate.root, mode.root, application.root, signalType.root, complexity.root],
    read: () =>
      defined({
        bitrate: bitrate.read(),
        bitrateMode: mode.read(),
        application: application.read(),
        signalType: signalType.read(),
        complexity: complexity.read(),
      }),
  };
}

function flacPanel(): Panel<"flac"> {
  const bitDepth = selectField<NonNullable<FlacOptions["bitDepth"]>>({
    id: "opt-flac-bit-depth",
    label: "비트 깊이",
    choices: { 16: "16비트", 24: "24비트" },
    initial: 16,
  });
  const compressionLevel = numberField({
    id: "opt-flac-compression-level",
    label: "압축 수준",
    hint: "0(가장 빠름) 이상 8(가장 작음) 이하의 정수. 기본값은 5입니다.",
    min: 0,
    max: 8,
    step: "1",
    initial: 5,
  });
  return {
    fields: [bitDepth.root, compressionLevel.root],
    read: () => defined({ bitDepth: bitDepth.read(), compressionLevel: compressionLevel.read() }),
  };
}

export interface CodecOptionsView {
  /**
   * 선택한 코덱의 옵션 영역만 보인다. 접은 영역은 탭 순서와 보조 기술에서 빠진다.
   * `label`은 영역 제목에 쓸 형식 이름이다. 생략하면 코덱 이름표를 쓴다.
   */
  show(codec: CodecName | undefined, label?: string): void;
  /** 숨겨져 있어도 해당 코덱 영역의 입력값을 읽는다. */
  read<Name extends CodecName>(codec: Name): CodecOptionsMap[Name];
  setDisabled(disabled: boolean): void;
}

export function mountCodecOptions(container: HTMLElement): CodecOptionsView {
  // 코덱이 늘면 이 표에 항목이 없어서 컴파일 오류가 난다.
  const panels = {
    mp3: mp3Panel(),
    vorbis: vorbisPanel(),
    opus: opusPanel(),
    flac: flacPanel(),
  } satisfies { [Name in CodecName]: Panel<Name> };

  const fieldsets = new Map<CodecName, HTMLFieldSetElement>();
  for (const name of Object.keys(panels) as CodecName[]) {
    const fieldset = document.createElement("fieldset");
    fieldset.id = `options-${name}`;
    fieldset.className = "codec-options";
    fieldset.hidden = true;
    const legend = document.createElement("legend");
    legend.textContent = `${labels[name]} 옵션`;
    fieldset.append(legend, ...panels[name].fields);
    container.append(fieldset);
    fieldsets.set(name, fieldset);
  }

  return {
    show(codec, label) {
      for (const [name, fieldset] of fieldsets) fieldset.hidden = name !== codec;
      // 같은 코덱을 다른 컨테이너로 내보내는 형식이 있어 제목을 매번 다시 쓴다.
      if (codec !== undefined) {
        fieldsets
          .get(codec)!
          .querySelector("legend")!.textContent = `${label ?? labels[codec]} 옵션`;
      }
    },
    read: <Name extends CodecName>(codec: Name) =>
      (panels[codec] as Panel<Name>).read() as CodecOptionsMap[Name],
    setDisabled(disabled) {
      for (const fieldset of fieldsets.values()) fieldset.disabled = disabled;
    },
  };
}
