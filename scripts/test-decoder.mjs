import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { encodeWav, loadCodec } from "../packages/wasm-media-encoders/dist/es/index.mjs";
import { codecs } from "./lib/codecs.mjs";

const seconds = 2;

// 허용 오차와 docs/design의 측정은 이 FFmpeg 버전 기준이다. `.devcontainer/Dockerfile`이 같은 버전을 고정한다.
// 도구가 없거나 버전이 다르면 검사를 건너뛰지 않고 실패한다. 건너뛴 검사를 통과로 읽는 일을 막기 위해서다.
const ffmpegVersion = "7.0.2";
for (const tool of ["ffmpeg", "ffprobe"]) {
  const { stdout, error } = spawnSync(tool, ["-version"], { encoding: "utf8" });
  if (error) {
    throw new Error(
      `${tool}를 실행할 수 없습니다(${error.code}). 개발 이미지(.devcontainer)에서 실행하세요.`,
    );
  }
  const version = /version (\S+)/.exec(stdout)?.[1];
  if (!version?.startsWith(`${ffmpegVersion}-`) && version !== ffmpegVersion) {
    throw new Error(
      `${tool} 버전이 ${version ?? "알 수 없음"}입니다. ${ffmpegVersion}이 필요합니다.`,
    );
  }
}

// 핸들을 로드해 encodeAudio를 부르고 패치를 적용한 바이트만 돌려준다.
async function encodeAudio({ codec, wasm, ...options }) {
  const handle = await loadCodec(codec, { wasm });
  return (await handle.encodeAudio(options)).bytes;
}

function run(tool, args, input) {
  const { stdout, stderr, status, error } = spawnSync(tool, args, {
    input,
    maxBuffer: 4 * 1024 * 1024,
    timeout: 15000,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`${tool} 종료 코드 ${status}: ${stderr}`);
  return stdout;
}

// 파일 입력으로 읽는다. FFmpeg는 파이프 입력에서 컨테이너 길이를 계산하지 않고,
// MP3 태그의 끝 패딩도 자르지 못해 실제 사용(파일, 오디오 요소)보다 길게 디코딩한다.
function withFile(encoded, callback) {
  const directory = mkdtempSync(join(tmpdir(), "wasm-media-"));
  try {
    const file = join(directory, "audio");
    writeFileSync(file, encoded);
    return callback(file);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

function inspectAudio(encoded, expectedCodec, channels, sampleRate) {
  const frames = sampleRate * seconds;
  withFile(encoded, (file) => {
    const probe = JSON.parse(
      run("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_name,sample_rate,channels:format=duration",
        "-of",
        "json",
        file,
      ]),
    );
    assert.deepEqual(probe.streams, [
      { codec_name: expectedCodec, sample_rate: String(sampleRate), channels },
    ]);

    // 컨테이너 길이. VBR MP3는 Xing 태그가 없으면 첫 프레임의 비트레이트로 추정해 크게 어긋난다.
    // Opus의 pre-skip(6.5 ms)과 MP3 프레임 단위 올림(약 33 ms)을 허용한다.
    const duration = Number(probe.format.duration);
    assert.ok(Math.abs(duration - frames / sampleRate) < 0.05, `컨테이너 길이 ${duration}초`);

    const pcm = run("ffmpeg", [
      "-v",
      "error",
      "-xerror",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-c:a",
      "pcm_s16le",
      "-f",
      "s16le",
      "pipe:1",
    ]);
    const decodedFrames = pcm.length / (channels * 2);
    // MP3는 finish() 뒤 패치로 LAME 태그(Xing/Info)가 채워져 디코더가 시작 지연과 끝 패딩을 잘라 길이가 입력과 같다.
    // 이 Vorbis fixture에서 FFmpeg가 시작 겹침 구간으로 버리는 최대 128샘플을 허용한다.
    const minFrames = expectedCodec === "vorbis" ? frames - 128 : frames;
    assert.ok(
      Number.isInteger(decodedFrames) && decodedFrames >= minFrames && decodedFrames <= frames,
      `디코딩 길이 ${decodedFrames}프레임, 기대 범위 ${minFrames}–${frames}프레임`,
    );
  });
}

for (const { name: codec, wasmFile, sampleRate } of codecs) {
  const frames = sampleRate * seconds;
  for (const channels of [1, 2]) {
    test(`${codec} ${channels}채널 출력을 FFmpeg로 디코딩한다`, async () => {
      const wasm = await readFile(
        new URL(`../packages/wasm-media-encoders/wasm/${wasmFile}`, import.meta.url),
      );
      const pcm = Array.from({ length: channels }, (_, channel) =>
        Float32Array.from(
          { length: frames },
          (_, frame) =>
            0.3 * Math.sin((2 * Math.PI * (channel === 0 ? 440 : 660) * frame) / sampleRate),
        ),
      );
      const encoded = await encodeAudio({ codec, sampleRate, pcm, wasm });
      inspectAudio(encoded, codec, channels, sampleRate);
      assert.throws(() =>
        inspectAudio(encoded.slice(0, encoded.length / 2), codec, channels, sampleRate),
      );
      assert.throws(() => inspectAudio(new Uint8Array(0), codec, channels, sampleRate));
      assert.throws(() => inspectAudio(Uint8Array.of(0, 1, 2, 3), codec, channels, sampleRate));
    });
  }
}

// patchable: false는 이미 보낸 바이트를 고칠 수 없는 소비자용이다. 패치가 없어도 디코더가 끝까지 읽어야 한다.
// MP3는 태그가 없어 시작 지연과 끝 패딩을 자르지 못하므로 길이를 정확히 요구하지 않는다.
for (const { name: codec, wasmFile, sampleRate } of codecs.filter(({ name }) =>
  ["mp3", "flac"].includes(name),
)) {
  test(`${codec} patchable:false 출력을 FFmpeg로 끝까지 디코딩한다`, async () => {
    const wasm = await readFile(
      new URL(`../packages/wasm-media-encoders/wasm/${wasmFile}`, import.meta.url),
    );
    const frames = sampleRate * seconds;
    const pcm = [
      Float32Array.from(
        { length: frames },
        (_, frame) => 0.3 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate),
      ),
    ];
    const encoded = await encodeAudio({ codec, sampleRate, pcm, wasm, patchable: false });
    // 빈 Xing/Info 프레임이 없고, FLAC은 총 샘플 수를 모른다.
    if (codec === "mp3") {
      assert.ok(
        !Buffer.from(encoded.subarray(0, 64))
          .toString("latin1")
          .match(/Xing|Info/),
      );
    }
    const decoded = withFile(encoded, (file) =>
      run("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-f", "s16le", "pipe:1"]),
    );
    const decodedFrames = decoded.length / 2;
    assert.ok(
      decodedFrames >= frames && decodedFrames <= frames + 2304,
      `디코딩 길이 ${decodedFrames}프레임, 입력 ${frames}프레임`,
    );
  });
}

// FLAC은 무손실이므로 FFmpeg 디코딩 결과가 JS에서 계산한 양자화 값과 정확히 같아야 한다.
// 변환 규칙: 비트 깊이의 2^(n-1)배, 범위 밖은 자름, NaN은 0, 반올림은 0에서 먼 쪽.
function quantize(sample, bitDepth) {
  if (Number.isNaN(sample)) return 0;
  const scale = 2 ** (bitDepth - 1);
  const scaled = Math.min(Math.max(Math.fround(sample * scale), -scale), scale - 1);
  return scaled >= 0 ? Math.trunc(scaled + 0.5) : Math.trunc(scaled - 0.5);
}

for (const bitDepth of [16, 24]) {
  test(`flac ${bitDepth}비트 출력은 양자화한 입력과 비트 단위로 같다`, async () => {
    const flac = codecs.find(({ name }) => name === "flac");
    const wasm = await readFile(
      new URL(`../packages/wasm-media-encoders/wasm/${flac.wasmFile}`, import.meta.url),
    );
    const edges = [2, -2, NaN, Infinity, -Infinity, 1, -1, 0.5, -0.5, 0.99999, 1 / 131072];
    const tone = Array.from(
      { length: flac.sampleRate },
      (_, frame) => 0.4 * Math.sin((2 * Math.PI * 440 * frame) / flac.sampleRate),
    );
    const pcm = [Float32Array.from([...edges, ...tone])];
    const encoded = await encodeAudio({
      codec: "flac",
      sampleRate: flac.sampleRate,
      pcm,
      bitDepth,
      wasm,
    });
    const decoded = run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        "-i",
        "pipe:0",
        "-c:a",
        `pcm_s${bitDepth}le`,
        "-f",
        `s${bitDepth}le`,
        "pipe:1",
      ],
      encoded,
    );
    const bytes = bitDepth / 8;
    assert.equal(decoded.length, pcm[0].length * bytes);
    const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
    for (let i = 0; i < pcm[0].length; i++) {
      const value =
        bitDepth === 16
          ? view.getInt16(i * 2, true)
          : view.getUint16(i * 3, true) | (view.getInt8(i * 3 + 2) << 16);
      assert.equal(value, quantize(pcm[0][i], bitDepth), `샘플 ${i}`);
    }

    // finish() 뒤 패치로 STREAMINFO의 총 샘플 수와 MD5가 채워져, ffprobe가 길이를 읽고 MD5가 디코딩 결과와 같다.
    const probe = JSON.parse(
      run(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "json", "-i", "pipe:0"],
        encoded,
      ),
    );
    assert.ok(
      Math.abs(Number(probe.format.duration) - pcm[0].length / flac.sampleRate) < 1e-6,
      `길이 ${probe.format.duration}`,
    );
    assert.equal(
      Buffer.from(encoded.subarray(8 + 18, 8 + 34)).toString("hex"),
      createHash("md5").update(decoded).digest("hex"),
    );
  });
}

// Opus는 지원하지 않는 샘플레이트를 래퍼가 48 kHz로 리샘플링한다.
// 디코딩 길이는 round(입력 프레임 × 48000 / 입력 샘플레이트)이고, 시간 이동 없이 비교한 SNR이 높아야 한다.
for (const sampleRate of [22050, 44100, 96000]) {
  for (const channels of [1, 2]) {
    test(`opus ${sampleRate} Hz ${channels}채널 입력을 48 kHz로 리샘플링해 정렬된 오디오로 디코딩한다`, async () => {
      const opus = codecs.find(({ name }) => name === "opus");
      const wasm = await readFile(
        new URL(`../packages/wasm-media-encoders/wasm/${opus.wasmFile}`, import.meta.url),
      );
      const frames = sampleRate * seconds + 137;
      const frequency = (channel) => (channel === 0 ? 440 : 660);
      const pcm = Array.from({ length: channels }, (_, channel) =>
        Float32Array.from(
          { length: frames },
          (_, frame) => 0.3 * Math.sin((2 * Math.PI * frequency(channel) * frame) / sampleRate),
        ),
      );
      const encoded = await encodeAudio({ codec: "opus", sampleRate, pcm, wasm });
      const probe = JSON.parse(
        run(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_entries",
            "stream=codec_name,sample_rate,channels",
            "-of",
            "json",
            "-i",
            "pipe:0",
          ],
          encoded,
        ),
      );
      assert.deepEqual(probe.streams, [{ codec_name: "opus", sample_rate: "48000", channels }]);
      const decoded = run(
        "ffmpeg",
        ["-v", "error", "-xerror", "-i", "pipe:0", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"],
        encoded,
      );
      const expectedFrames = Math.round((frames * 48000) / sampleRate);
      assert.equal(decoded.length / (channels * 2), expectedFrames);

      const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
      let signal = 0;
      let noise = 0;
      for (let frame = 3000; frame < expectedFrames - 3000; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          const reference =
            0.3 * Math.sin((2 * Math.PI * frequency(channel) * frame) / 48000) * 32768;
          const value = view.getInt16((frame * channels + channel) * 2, true);
          signal += reference ** 2;
          noise += (value - reference) ** 2;
        }
      }
      const snr = 10 * Math.log10(signal / noise);
      assert.ok(snr > 35, `SNR ${snr.toFixed(1)} dB`);
    });
  }
}

function decodeS16(encoded) {
  return withFile(encoded, (file) =>
    run("ffmpeg", [
      "-v",
      "error",
      "-xerror",
      "-i",
      file,
      "-c:a",
      "pcm_s16le",
      "-f",
      "s16le",
      "pipe:1",
    ]),
  );
}

for (const channels of [1, 2]) {
  test(`WAV ${channels}채널을 원래 PCM 값으로 디코딩한다`, async () => {
    const pcm = Array.from({ length: channels }, (_, channel) =>
      Float32Array.of(-Infinity, NaN, (channel ? 1 : -1) / 65536, 1, Infinity),
    );
    const { bytes } = await encodeWav({ pcm, sampleRate: 44100 });
    const decoded = decodeS16(bytes);
    const values = Array.from({ length: decoded.length / 2 }, (_, index) =>
      decoded.readInt16LE(index * 2),
    );
    assert.deepEqual(
      values,
      channels === 1
        ? [-32768, 0, -1, 32767, 32767]
        : [-32768, -32768, 0, 0, -1, 1, 32767, 32767, 32767, 32767],
    );
  });
}

for (const { sampleRate, channels, frames, patchable } of [
  { sampleRate: 48000, channels: 1, frames: 649, patchable: true },
  { sampleRate: 44100, channels: 2, frames: 3089, patchable: true },
  { sampleRate: 16000, channels: 1, frames: 35201, patchable: true },
  { sampleRate: 48000, channels: 2, frames: 101003, patchable: false },
]) {
  test(`WebM ${sampleRate} Hz ${channels}채널 ${frames}프레임의 지연과 끝 패딩을 제거한다`, async () => {
    const handle = await loadCodec("opus");
    const pcm = Array.from({ length: channels }, (_, channel) =>
      Float32Array.from({ length: frames }, (_, frame) => 0.4 * Math.sin(frame / (15 + channel))),
    );
    const ogg = await handle.encodeAudio({ pcm, sampleRate });
    const webm = await handle.encodeAudio({ pcm, sampleRate, container: "webm", patchable });
    const decoded = decodeS16(webm.bytes);
    assert.equal(decoded.length, Math.round((frames * 48000) / sampleRate) * channels * 2);
    assert.deepEqual(decoded, decodeS16(ogg.bytes));
  });
}

test("Opus 패킷 하나의 WebM 출력은 FFmpeg의 Ogg 재포장 결과와 디코딩 샘플이 같다", async () => {
  const handle = await loadCodec("opus");
  const pcm = [Float32Array.of(0.4)];
  const ogg = await handle.encodeAudio({ pcm, sampleRate: 48000 });
  const webm = await handle.encodeAudio({ pcm, sampleRate: 48000, container: "webm" });
  const reference = withFile(ogg.bytes, (file) =>
    run("ffmpeg", ["-v", "error", "-i", file, "-c", "copy", "-f", "webm", "pipe:1"]),
  );
  // FFmpeg 7.0.2는 시작 지연과 끝 패딩을 같은 WebM 패킷에서 처리할 때 지연 312프레임을 남긴다.
  const decoded = decodeS16(webm.bytes);
  assert.deepEqual(decoded, decodeS16(reference));
  const expected = decodeS16(ogg.bytes);
  assert.equal(expected.length, 2);
  assert.equal(decoded.length, 313 * 2);
  assert.deepEqual(decoded.subarray(-2), expected);
});
