import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { flacCodec } from "../codecs/flac";
import { mp3Codec } from "../codecs/mp3";
import { opusCodec } from "../codecs/opus";
import { vorbisCodec } from "../codecs/vorbis";
import { enums, layouts } from "../generated/layouts";
import { instantiateReady, openSession, type WasmEncoderExports } from "../wasm/session";

// 각 C 래퍼의 enc_init은 JS 검증과 같은 범위를 다시 검사한다. JS 검증이 먼저 막으므로
// 공개 API로는 C 검사에 닿지 못한다. 이 파일은 유효한 파라미터를 직렬화한 뒤 필드 하나만 바꿔
// 실제 WASM의 enc_init에 직접 넣고, 같은 경계를 TS serialize에도 적용해 둘의 차이를 드러낸다.
// seam은 wasm-session.test.ts와 같은 `openSession`이다.

type CodecName = "flac" | "mp3" | "opus" | "vorbis";
type Verdict = "accept" | "reject";

const codecs = { flac: flacCodec, mp3: mp3Codec, opus: opusCodec, vorbis: vorbisCodec } as const;

const baseOptions = {
  flac: { channels: 1, sampleRate: 44100 },
  mp3: { channels: 1, sampleRate: 44100 },
  opus: { channels: 1, sampleRate: 48000 },
  vorbis: { channels: 1, sampleRate: 44100 },
} as const;

const format = { mimeType: "", mimeTypeWithCodecs: "", extension: "" };

/** `signal` 필드의 공개 옵션 이름. 나머지 enum은 필드 이름과 같다. */
const optionNameOf: Record<string, string> = { signal: "signalType" };

interface Row {
  codec: CodecName;
  /** C 파라미터 구조체에서 바꿀 필드와 값. 여러 필드를 함께 바꾸는 행도 있다. */
  patch: Record<string, number>;
  /** C enc_init의 판정. */
  c: Verdict;
  /** 같은 경계를 TS serialize에 준 옵션. `null`이면 공개 옵션으로 표현할 수 없는 값이다. */
  options: Record<string, unknown> | null;
  /** TS serialize의 판정. 생략하면 `c`와 같다. 다르면 `reason`에 이유를 적는다. */
  ts?: Verdict;
  reason?: string;
}

const rows: Row[] = [];

function row(
  codec: CodecName,
  patch: Row["patch"],
  c: Verdict,
  options: Row["options"],
  extra: { ts?: Verdict; reason?: string } = {},
) {
  rows.push({ codec, patch, c, options, ...extra });
}

// 채널 수. ENC_BUFFERS.pcm_ret[2]에 접근하므로 범위 밖 값이 들어가면 메모리 안전 문제다.
// 라이브러리도 거부하는 값이 있어(Opus 채널 0·3, FLAC 채널 0·3의 일부 등) 모든 거부 행이 C 검사만의 증거는 아니다.
// C 검사가 유일한 방어선인 행: FLAC 채널 3, MP3 채널 3(LAME은 채널 수 설정의 반환값을 쓰지 않는다), Vorbis 채널 3,
// Opus 샘플레이트 7999·192001, FLAC 비트 깊이 20·32, FLAC 압축 레벨 9(libFLAC은 8로 자른다), MP3 전체 거부 행.
for (const codec of Object.keys(codecs) as CodecName[]) {
  row(codec, { channelCount: 0 }, "reject", { channels: 0 });
  row(codec, { channelCount: 3 }, "reject", { channels: 3 });
  row(codec, { channelCount: 0xffffffff }, "reject", { channels: -1 });
  row(codec, { channelCount: 1 }, "accept", { channels: 1 });
  row(codec, { channelCount: 2 }, "accept", { channels: 2 });
}

// Opus 샘플레이트. 8~192 kHz.
row("opus", { sampleRate: 7999 }, "reject", { sampleRate: 7999 });
row("opus", { sampleRate: 192001 }, "reject", { sampleRate: 192001 });
row("opus", { sampleRate: 0 }, "reject", { sampleRate: 0 });
row("opus", { sampleRate: 8000 }, "accept", { sampleRate: 8000 });
row("opus", { sampleRate: 192000 }, "accept", { sampleRate: 192000 });

// Opus complexity. 0~10.
row("opus", { complexity: 11 }, "reject", { complexity: 11 });
row("opus", { complexity: 0xffffffff }, "reject", { complexity: -1 });
row("opus", { complexity: 10 }, "accept", { complexity: 10 });
row("opus", { complexity: 0 }, "accept", { complexity: 0 });

// enum 값. 값 목록은 생성된 `enums`에서 읽으므로 codecs.json에 값을 추가하면 이 행도 따라 늘어난다.
// 모든 값이 enc_init을 통과해야 한다. C의 값 대응(libopus 상수)을 빠뜨리면 여기서 실패한다.
for (const [codec, fields] of Object.entries(enums) as [
  CodecName,
  Record<string, Record<string, number>>,
][]) {
  for (const [field, values] of Object.entries(fields)) {
    const option = optionNameOf[field] ?? field;
    const count = Object.keys(values).length;
    for (const [key, value] of Object.entries(values)) {
      row(codec, { [field]: value }, "accept", { [option]: key });
    }
    // 값의 개수는 처음으로 유효하지 않은 값이다. 공개 옵션에는 대응하는 이름이 없다.
    row(codec, { [field]: count }, "reject", { [option]: "invalid" });
    row(codec, { [field]: 0xffffffff }, "reject", { [option]: "invalid" });
  }
}

// Opus bitrate. C는 0이면 libopus 기본값으로 두고, 그 밖의 값은 `OPUS_SET_BITRATE`에 넘긴다.
// libopus는 양수를 범위로 자르고 2^31 이상(부호 있는 변환 뒤 음수)은 거부한다. 0xffffffff는 -1이라 OPUS_BITRATE_MAX로 통과한다.
row("opus", { bitrate: 0 }, "accept", null);
row("opus", { bitrate: 0x80000000 }, "reject", { bitrate: 0x80000000 });
row("opus", { bitrate: 6000 }, "accept", { bitrate: 6000 });
row("opus", { bitrate: 510000 }, "accept", { bitrate: 510000 });
row(
  "opus",
  { bitrate: 5999 },
  "accept",
  { bitrate: 5999 },
  {
    ts: "reject",
    reason: "TS는 6000~510000만 받는다. C는 libopus가 범위로 자르도록 둔다.",
  },
);
row(
  "opus",
  { bitrate: 510001 },
  "accept",
  { bitrate: 510001 },
  {
    ts: "reject",
    reason: "TS는 6000~510000만 받는다. C는 libopus가 범위로 자르도록 둔다.",
  },
);

// FLAC 샘플레이트. 1~655350(FLAC__MAX_SAMPLE_RATE).
row("flac", { sampleRate: 0 }, "reject", { sampleRate: 0 });
row("flac", { sampleRate: 655351 }, "reject", { sampleRate: 655351 });
row("flac", { sampleRate: 1 }, "accept", { sampleRate: 1 });
row("flac", { sampleRate: 655350 }, "accept", { sampleRate: 655350 });

// FLAC 비트 깊이. 16과 24만 받는다.
row("flac", { bitsPerSample: 20 }, "reject", { bitDepth: 20 });
row("flac", { bitsPerSample: 0 }, "reject", { bitDepth: 0 });
row("flac", { bitsPerSample: 32 }, "reject", { bitDepth: 32 });
row("flac", { bitsPerSample: 16 }, "accept", { bitDepth: 16 });
row("flac", { bitsPerSample: 24 }, "accept", { bitDepth: 24 });

// FLAC 압축 레벨. 0~8.
row("flac", { compressionLevel: 9 }, "reject", { compressionLevel: 9 });
row("flac", { compressionLevel: 0xffffffff }, "reject", { compressionLevel: -1 });
row("flac", { compressionLevel: 8 }, "accept", { compressionLevel: 8 });
row("flac", { compressionLevel: 0 }, "accept", { compressionLevel: 0 });

// MP3 비트레이트와 VBR 품질은 정확히 하나만 설정해야 한다.
// C는 `bitrate != 0`이면 CBR, `vbrQuality >= 0`이면 VBR로 읽는다. 공개 옵션은 이 둘을 한 값으로 묶어 둘 다 설정하는 경우를 만들 수 없다.
row("mp3", { bitrate: 128, vbrQuality: 2 }, "reject", null);
row("mp3", { bitrate: 0, vbrQuality: -1 }, "reject", null);
// NaN은 `>= 0` 비교가 거짓이라 VBR이 아닌 것으로 읽는다. bitrate도 0이면 둘 다 없는 경우다.
row("mp3", { bitrate: 0, vbrQuality: NaN }, "reject", {
  rateControl: { mode: "vbr", quality: NaN },
});
row("mp3", { bitrate: 128, vbrQuality: -1 }, "accept", { rateControl: { mode: "cbr", kbps: 128 } });
row("mp3", { bitrate: 0, vbrQuality: 4 }, "accept", { rateControl: { mode: "vbr", quality: 4 } });

// MP3 샘플레이트. C는 1~2^31-1(LAME의 int 인자)이고 TS도 같다.
row("mp3", { sampleRate: 0 }, "reject", { sampleRate: 0 });
row("mp3", { sampleRate: 0xffffffff }, "reject", { sampleRate: 0xffffffff });
row("mp3", { sampleRate: 0x80000000 }, "reject", { sampleRate: 0x80000000 });
row("mp3", { sampleRate: 1 }, "accept", { sampleRate: 1 });
row("mp3", { sampleRate: 0x7fffffff }, "accept", { sampleRate: 0x7fffffff });

// MP3에서 C가 LAME에 맡기는 값. TS가 더 좁게 막는다.
row(
  "mp3",
  { vbrQuality: 10 },
  "accept",
  { rateControl: { mode: "vbr", quality: 10 } },
  {
    ts: "reject",
    reason: "TS는 VBR 품질 0 이상 10 미만만 받는다. C는 LAME이 자르도록 둔다.",
  },
);
row(
  "mp3",
  { bitrate: 1, vbrQuality: -1 },
  "accept",
  { rateControl: { mode: "cbr", kbps: 1 } },
  {
    ts: "reject",
    reason: "TS는 MPEG 규격의 CBR 값(8~320)만 받는다. C는 LAME이 가까운 값으로 맞춘다.",
  },
);
row(
  "mp3",
  { outSampleRate: 5 },
  "accept",
  { outputSampleRate: 5 },
  {
    ts: "reject",
    reason: "TS는 MP3가 지원하는 출력 샘플레이트 9개만 받는다. C는 LAME이 가까운 값으로 맞춘다.",
  },
);

// Vorbis에서 C가 libvorbis에 맡기는 값.
row("vorbis", { sampleRate: 0 }, "reject", { sampleRate: 0 });
row("vorbis", { sampleRate: 1 }, "accept", { sampleRate: 1 });
row(
  "vorbis",
  { vbrQuality: 11 },
  "accept",
  { vbrQuality: 11 },
  {
    ts: "reject",
    reason: "TS는 -1~10만 받는다. C는 libvorbis가 자르도록 둔다.",
  },
);
row(
  "vorbis",
  { vbrQuality: NaN },
  "accept",
  { vbrQuality: NaN },
  {
    ts: "reject",
    reason: "TS는 유한한 값만 받는다. C는 libvorbis에 맡긴다.",
  },
);
row("vorbis", { vbrQuality: -2 }, "reject", { vbrQuality: -2 });
row("vorbis", { vbrQuality: -1 }, "accept", { vbrQuality: -1 });
row("vorbis", { vbrQuality: 10 }, "accept", { vbrQuality: 10 });
row(
  "vorbis",
  { sampleRate: 0x7fffffff },
  "reject",
  { sampleRate: 0x7fffffff },
  {
    ts: "accept",
    reason:
      "TS는 샘플레이트 상한을 2^31-1로만 막는다. libvorbis가 이 값을 거부해 encoder-init-failed로 끝난다.",
  },
);

const wasms = new Map<CodecName, WasmEncoderExports>();

beforeAll(async () => {
  for (const name of Object.keys(codecs) as CodecName[]) {
    const bytes = await readFile(new URL(`../../wasm/${name}.wasm`, import.meta.url));
    wasms.set(name, await instantiateReady(await WebAssembly.compile(bytes)));
  }
});

function wasmOf(name: CodecName): WasmEncoderExports {
  const wasm = wasms.get(name);
  if (!wasm) throw new Error(`WASM이 로드되지 않았습니다: ${name}`);
  return wasm;
}

/** 유효한 기본 옵션을 직렬화한 뒤 `patch`의 필드만 레이아웃 오프셋에 직접 쓴다. */
function patchedParams(name: CodecName, patch: Row["patch"]): Uint8Array {
  const bytes = codecs[name].serialize(baseOptions[name] as never);
  const fields = layouts[name].fields as Record<string, { offset: number; type: string }>;
  const view = new DataView(bytes.buffer);
  for (const [field, value] of Object.entries(patch)) {
    const spec = fields[field];
    if (!spec) throw new Error(`${name}에 없는 필드입니다: ${field}`);
    if (spec.type === "f32") view.setFloat32(spec.offset, value, true);
    else if (spec.type === "i32") view.setInt32(spec.offset, value, true);
    else view.setUint32(spec.offset, value, true);
  }
  return bytes;
}

function tryOpen(name: CodecName, patch: Row["patch"]): Verdict | { code: string } {
  const params = patchedParams(name, patch);
  try {
    // 채널 수는 enc_init 결과로만 판정하므로 세션의 채널 인자는 쓰이지 않는다.
    const session = openSession(wasmOf(name), { format, channels: 1, params });
    session.dispose();
    return "accept";
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "encoder-init-failed") return "reject";
    return { code: code ?? String(error) };
  }
}

function label(item: Row): string {
  return `${item.codec} ${JSON.stringify(item.patch)}`;
}

describe("C enc_init 방어 검사", () => {
  test.each(rows)("$codec $patch → $c", (item) => {
    expect(tryOpen(item.codec, item.patch), label(item)).toBe(item.c);
  });

  test("기본 파라미터는 모든 코덱에서 enc_init을 통과한다", () => {
    for (const name of Object.keys(codecs) as CodecName[]) {
      expect(tryOpen(name, {}), name).toBe("accept");
    }
  });
});

describe("TS serialize 경계", () => {
  const withOptions = rows.filter((item) => item.options !== null);

  const titled = withOptions.map(
    (item) =>
      [`${item.codec} ${JSON.stringify(item.options)} → ${item.ts ?? item.c}`, item] as const,
  );

  test.each(titled)("%s", (_title, item) => {
    const expected = item.ts ?? item.c;
    const options = { ...baseOptions[item.codec], ...item.options } as never;
    let actual: Verdict = "accept";
    try {
      codecs[item.codec].serialize(options);
    } catch (error) {
      expect((error as { code?: string }).code, label(item)).toBe("invalid-option");
      actual = "reject";
    }
    expect(actual, `${label(item)}${item.reason ? ` (${item.reason})` : ""}`).toBe(expected);
  });

  test("TS와 C의 판정이 다른 행은 모두 이유가 적혀 있다", () => {
    for (const item of rows) {
      if (item.ts !== undefined && item.ts !== item.c) {
        expect(item.reason, label(item)).toBeTruthy();
      }
    }
  });
});

describe("enc_init 실패 뒤 자원 해제", () => {
  // 실패 경로가 할당한 cfg·버퍼를 놓치면 반복할 때마다 WASM 메모리가 커진다.
  // 거부 행 가운데 코덱 래퍼가 할당을 마친 뒤 실패하는 값(Opus의 complexity·enum)이 이 경로를 지난다.
  const repeat = 150;

  function memoryAfterRejects(name: CodecName, patches: Row["patch"][]): [number, number] {
    const wasm = wasmOf(name);
    for (const patch of patches) tryOpen(name, patch);
    const before = wasm.memory.buffer.byteLength;
    for (let i = 0; i < repeat; i++) {
      for (const patch of patches) expect(tryOpen(name, patch)).toBe("reject");
    }
    return [before, wasm.memory.buffer.byteLength];
  }

  test.each(["flac", "mp3", "opus", "vorbis"] as const)(
    "%s는 거부한 init을 반복해도 WASM 메모리가 늘지 않는다",
    (name) => {
      const patches = rows
        .filter((item) => item.codec === name && item.c === "reject")
        .map((item) => item.patch);
      const [before, after] = memoryAfterRejects(name, patches);
      expect(after).toBe(before);
    },
  );

  test("대조: 세션을 해제하지 않으면 같은 방법으로 메모리 증가가 보인다", () => {
    const wasm = wasmOf("opus");
    const before = wasm.memory.buffer.byteLength;
    const params = patchedParams("opus", {});
    const pointers: number[] = [];
    const ptr = wasm.malloc(params.byteLength);
    new Uint8Array(wasm.memory.buffer, ptr, params.byteLength).set(params);
    try {
      // 인코더 하나가 수백 KB를 잡으므로 충분히 열면 초기 메모리를 넘는다.
      for (let i = 0; i < 400; i++) pointers.push(wasm.enc_init(ptr));
      expect(wasm.memory.buffer.byteLength).toBeGreaterThan(before);
    } finally {
      for (const cfg of pointers) if (cfg) wasm.enc_free(cfg);
      wasm.free(ptr);
    }
  });
});
