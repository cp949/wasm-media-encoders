import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { waitFor, withChromium } from "./lib/chromium.mjs";
import { codecs } from "./lib/codecs.mjs";

const root = resolve(import.meta.dirname, "..");
const library = join(root, "packages/wasm-media-encoders");
const dist = join(root, "apps/demo/dist");
const fixture = join(library, "src/__tests__/test.wav");

const wasmRequests = [];
let failDemoWasm = false;
const libraryPage = `<!doctype html><meta charset="utf-8">
  <script type="module">
    import * as esm from "/library/dist/es/index.mjs";
${codecs.map(({ name }) => `    import * as ${name} from "/library/dist/es/${name}.mjs";`).join("\n")}
    window.encoders = { esm, ${codecs.map(({ name }) => name).join(", ")} };
  </script>`;

// 라이브러리 import 페이지를 만들고, 데모 WASM 실패를 주입하고, WASM 요청을 기록한다.
function route({ path }) {
  if (path === "/library.html") return { type: "text/html; charset=utf-8", body: libraryPage };
  if (!path.endsWith(".wasm")) return undefined;
  if (failDemoWasm && !path.startsWith("/library/")) return { status: 503 };
  wasmRequests.push(path);
  return undefined;
}

// 모노 16비트 사인파 WAV. 데모의 샘플레이트 선택 시험이 원본 샘플레이트를 정하는 데 쓴다.
function monoWav(sampleRate, seconds) {
  const frames = Math.round(sampleRate * seconds);
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame++) {
    wav.writeInt16LE(
      Math.round(8192 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate)),
      44 + frame * 2,
    );
  }
  return wav;
}

let passed = 0;

try {
  await withChromium(
    { roots: { "/library/": library, "/": dist }, route },
    async ({ product, tempDir, exceptions, send, evaluate, visit }) => {
      console.log(product);
      await visit("/library.html", "Boolean(window.encoders)");
      assert.deepEqual(wasmRequests, [], "라이브러리를 import할 때 WASM을 요청하지 않아야 한다");
      for (const entry of ["esm", "codec"]) {
        for (const {
          extension: suffix,
          mimeType: mime,
          mimeTypeWithCodecs,
          name: codec,
          wasmFile,
          sampleRate,
        } of codecs) {
          wasmRequests.length = 0;
          const encoded = await evaluate(`(async () => {
        const api = window.encoders["${entry === "esm" ? "esm" : codec}"];
        const pcm = [Float32Array.from({ length: ${sampleRate} }, (_, i) => Math.sin(i / 16) * 0.2)];
        // 핸들은 한 번 로드하고 청크 세션과 단발 인코딩이 함께 쓴다. WASM 요청은 1건이어야 한다.
        const handle = await ${entry === "esm" ? `api.loadCodec("${codec}")` : "api.loadCodec()"};
        const session = await handle.createSession({ channels: 1, sampleRate: ${sampleRate} });
        let chunk, finished;
        try {
          chunk = session.encode(pcm);
          finished = session.finish();
        } finally {
          session.dispose();
        }
        const chunks = [chunk, finished.tail];
        api.applyPatches(chunks, finished.patches);
        // Chromium 75에는 Blob.prototype.arrayBuffer()가 없다(76부터). Response로 읽는다.
        const output = new Uint8Array(await new Response(new Blob(chunks)).arrayBuffer());
        const oneShot = await handle.encodeAudio({ sampleRate: ${sampleRate}, pcm });
        const audio = new AudioContext();
        try {
          const [fromChunks, fromOneShot] = await Promise.all([
            audio.decodeAudioData(output.buffer),
            audio.decodeAudioData(oneShot.bytes.buffer),
          ]);
          return [session.mimeType, fromChunks.numberOfChannels, fromChunks.length,
            fromOneShot.numberOfChannels, fromOneShot.length, handle.mimeTypeWithCodecs,
            oneShot.extension];
        } finally {
          await audio.close();
        }
      })()`);
          assert.deepEqual(wasmRequests, [`/library/wasm/${wasmFile}`]);
          assert.equal(encoded[0], mime);
          assert.equal(encoded[5], mimeTypeWithCodecs);
          assert.equal(encoded[6], suffix);
          assert.equal(encoded[1], 1);
          assert.ok(encoded[2] > 0);
          assert.equal(encoded[3], 1);
          assert.ok(encoded[4] > 0);
          console.log(`통과 ${entry} 청크 인코딩·디코딩 ${suffix}`);
          console.log(`통과 ${entry} 단발 인코딩·디코딩 ${suffix}`);
          passed += 2;
        }
      }

      const webm = await evaluate(`(async () => {
        const handle = await window.encoders.opus.loadCodec();
        const rate = 48000;
        const short = await handle.encodeAudio({
          sampleRate: rate, container: "webm", pcm: [new Float32Array(2225)],
        });
        const context = new AudioContext({ sampleRate: rate });
        const decoded = await context.decodeAudioData(short.bytes.buffer);
        const oneFrame = await handle.encodeAudio({
          sampleRate: rate, container: "webm", pcm: [Float32Array.of(0.4)],
        });
        const single = await context.decodeAudioData(oneFrame.bytes.buffer);
        await context.close();
        const stream = await handle.encodeAudio({
          sampleRate: rate, container: "webm",
          pcm: [Float32Array.from({ length: 144017 }, (_, i) => Math.sin(i / 16) * 0.2)],
        });
        const audio = document.createElement("audio");
        audio.muted = true;
        const waitFor = (event) => new Promise((resolve, reject) => {
          audio.addEventListener(event, resolve, { once: true });
          audio.addEventListener("error", () => reject(new Error(audio.error.message)), { once: true });
        });
        const ready = waitFor("loadeddata");
        const url = URL.createObjectURL(new Blob([stream.bytes], { type: stream.mimeType }));
        audio.src = url;
        await ready;
        const seeked = waitFor("seeked");
        audio.currentTime = 2.4;
        await seeked;
        window.playWebm = async () => {
          const played = waitFor("timeupdate");
          try {
            await audio.play();
            await played;
            return audio.currentTime;
          } finally {
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
            URL.revokeObjectURL(url);
          }
        };
        return [decoded.length, audio.duration, audio.currentTime, audio.seekable.length,
          single.length, single.getChannelData(0)[single.length - 1]];
      })()`);
      const playback = await send("Runtime.evaluate", {
        expression: "window.playWebm()",
        userGesture: true,
        awaitPromise: true,
        returnByValue: true,
      });
      assert.equal(playback.exceptionDetails, undefined, JSON.stringify(playback.exceptionDetails));
      assert.equal(webm[0], 2225);
      // 같은 패킷에 들어 있는 시작 지연과 끝 패딩 중 Chromium은 끝 패딩만 제거한다.
      assert.equal(webm[4], 313, String(webm));
      assert.ok(webm[5] > 0.2, String(webm));
      assert.ok(Math.abs(webm[1] - 144017 / 48000) < 0.002, String(webm));
      assert.ok(Math.abs(webm[2] - 2.4) < 0.02 && webm[3] > 0, String(webm));
      assert.ok(playback.result.value > webm[2], JSON.stringify(playback.result));
      console.log("통과 WebM 짧은 입력의 끝 샘플, 클러스터 사이 탐색과 재생");
      passed++;

      wasmRequests.length = 0;
      await visit(
        "/",
        "Boolean(document.querySelector('#source')) && document.readyState === 'complete'",
      );
      assert.deepEqual(wasmRequests, [], "데모 첫 화면에서 WASM을 받지 않아야 한다");
      console.log("통과 데모 첫 화면 WASM 요청 0건");
      passed++;
      await send("DOM.enable");
      const {
        root: { nodeId },
      } = await send("DOM.getDocument");
      const input = await send("DOM.querySelector", { nodeId, selector: "#source" });
      const downloadDir = join(tempDir, "downloads");
      await send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
      const demoFormats = [
        ...codecs,
        { name: "webm", extension: "webm", mimeType: "audio/webm" },
        { name: "wav", extension: "wav", mimeType: "audio/wav" },
      ];
      for (const { name, extension: suffix, mimeType: mime, wasmFile } of demoFormats) {
        wasmRequests.length = 0;
        await send("DOM.setFileInputFiles", { files: [fixture], nodeId: input.nodeId });
        await evaluate(
          `document.querySelector("#format").value = "${name}"; document.querySelector("#format").dispatchEvent(new Event("change")); document.querySelector("#convert").click(); true`,
        );
        await waitFor(
          () => evaluate('!document.querySelector("#sample").disabled'),
          `데모 ${suffix}`,
        );
        const observed = await evaluate(`(async () => {
      const link = document.querySelector("#download");
      if (!link.getAttribute("href")) throw new Error(document.querySelector("#status").textContent);
      const blob = await fetch(link.href).then(response => response.blob());
      const bytes = await fetch(link.href).then(response => response.arrayBuffer());
      const context = new AudioContext();
      try {
        const audio = await context.decodeAudioData(bytes);
        link.click();
        return [link.download, blob.type, audio.duration, audio.numberOfChannels];
      } finally {
        await context.close();
      }
    })()`);
        const visibleOptions = await evaluate(`(() => {
          const panel = document.querySelector("#codec-options fieldset:not([hidden])");
          return panel ? panel.id : null;
        })()`);
        assert.equal(
          visibleOptions,
          name === "wav" ? null : `options-${name === "webm" ? "opus" : name}`,
        );
        assert.deepEqual(observed.slice(0, 2), [`test.${suffix}`, mime]);
        assert.ok(observed[2] > 0);
        assert.equal(observed[3], 2);
        await waitFor(
          async () =>
            (await readFile(join(downloadDir, `test.${suffix}`)).catch(() => null))?.length,
          `다운로드 ${suffix}`,
        );
        assert.equal(wasmRequests.length, wasmFile ? 1 : 0, JSON.stringify(wasmRequests));
        if (wasmFile) {
          assert.match(
            wasmRequests[0],
            new RegExp(`^/assets/${wasmFile.replace(/\.wasm$/, "")}-[^/]+\\.wasm$`),
          );
        }
        console.log(`통과 데모 ${suffix} 파일 인코딩·디코딩·다운로드 및 WASM 요청 검사`);
        passed++;
      }

      const longFixture = join(tempDir, "long.wav");
      const sampleRate = 44100;
      const samples = sampleRate * 60;
      const wav = Buffer.alloc(44 + samples * 2);
      wav.write("RIFF");
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(sampleRate, 24);
      wav.writeUInt32LE(sampleRate * 2, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(samples * 2, 40);
      for (let frame = 0; frame < samples; frame++) {
        wav.writeInt16LE(
          Math.round(8192 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate)),
          44 + frame * 2,
        );
      }
      await writeFile(longFixture, wav);

      for (const { name, extension: suffix } of codecs) {
        await send("DOM.setFileInputFiles", { files: [longFixture], nodeId: input.nodeId });
        const aborted = await evaluate(`new Promise((resolve, reject) => {
      const progress = document.querySelector("#progress");
      const cancel = document.querySelector("#cancel");
      const sample = document.querySelector("#sample");
      if (!progress || !cancel) throw new Error("변환 진행률 또는 취소 버튼 없음");
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error(document.querySelector("#status").textContent));
      }, 10000);
      const observer = new MutationObserver(() => {
        if (progress.value <= 0 || progress.value >= 100 || progress.hidden) return;
        observer.disconnect();
        requestAnimationFrame(() => {
          clearTimeout(timeout);
          if (cancel.hidden || cancel.disabled || progress.value >= 100) {
            reject(new Error("진행률 갱신 뒤에도 UI가 응답해야 한다"));
            return;
          }
          const percent = progress.value;
          cancel.click();
          const canceled = document.querySelector("#status").textContent;
          const hidden = document.querySelector("#result").hidden;
          const hasLink = document.querySelector("#download").hasAttribute("href");
          sample.click();
          resolve([percent, canceled, hidden, hasLink, sample.disabled]);
        });
      });
      observer.observe(progress, { attributes: true });
      document.querySelector("#format").value = "${name}";
      document.querySelector("#convert").click();
    })`);
        assert.ok(aborted[0] > 0 && aborted[0] < 100);
        assert.deepEqual(aborted.slice(1), ["변환을 취소했습니다.", true, false, true]);
        console.log(`통과 데모 ${suffix} 긴 파일 진행률·UI 응답·취소`);
        passed++;
        await waitFor(
          () => evaluate('!document.querySelector("#sample").disabled'),
          `취소 뒤 재시도 ${suffix}`,
        );
        const retried = await evaluate(`(async () => {
      const link = document.querySelector("#download");
      if (!link.hasAttribute("href")) throw new Error(document.querySelector("#status").textContent);
      const bytes = await fetch(link.href).then(response => response.arrayBuffer());
      const context = new AudioContext();
      try {
        const audio = await context.decodeAudioData(bytes);
        link.click();
        return [link.download, audio.duration, audio.numberOfChannels];
      } finally {
        await context.close();
      }
    })()`);
        assert.equal(retried[0], `sample.${suffix}`);
        assert.ok(retried[1] >= 0.9 && retried[1] <= 1.2);
        assert.equal(retried[2], 1);
        await waitFor(
          async () =>
            (await readFile(join(downloadDir, `sample.${suffix}`)).catch(() => null))?.length,
          `재시도 다운로드 ${suffix}`,
        );
        console.log(`통과 데모 ${suffix} 취소 직후 재시도·디코딩·다운로드`);
        passed++;
      }

      // 코덱 옵션, 결과 수치, 샘플레이트 선택, 한국어 오류 문구.
      // 이 구역은 새 페이지에서 시작한다. 코덱별 첫 변환의 WASM 로드 안내(noteHidden)가 앞선 변환에
      // 영향받지 않아야 해서, 이 구역 앞에 데모 변환을 끼워 넣으면 그 단언이 깨진다.
      const quote = JSON.stringify;
      const ready =
        "Boolean(document.querySelector('#source')) && document.readyState === 'complete'";
      const setField = async (id, value) => {
        const applied = await evaluate(`(() => {
          const element = document.getElementById(${quote(id)});
          element.value = ${quote(String(value))};
          element.dispatchEvent(new Event("input", { bubbles: true }));
          element.dispatchEvent(new Event("change", { bubbles: true }));
          return element.value === ${quote(String(value))};
        })()`);
        assert.ok(applied, `${id}에 ${value}를 설정하지 못했다`);
      };
      const finished = (label) =>
        waitFor(() => evaluate('!document.querySelector("#sample").disabled'), label);
      const snapshot = () =>
        evaluate(`(() => {
          const text = (selector) => document.querySelector(selector).textContent;
          const keys = ["duration", "sample-rate", "channels", "size", "bitrate", "time", "speed"];
          return {
            status: text("#status"),
            errorCode: document.querySelector("#status").dataset.errorCode || null,
            resultHidden: document.querySelector("#result").hidden,
            noteHidden: document.querySelector("#stat-note").hidden,
            stats: Object.fromEntries(keys.map((key) => [key, text("#stat-" + key)])),
          };
        })()`);
      // 내장 샘플(440 Hz 1초 모노)을 변환하고 화면 상태를 읽는다.
      const runSample = async (codec, label) => {
        await setField("format", codec);
        await evaluate('document.querySelector("#sample").click(); true');
        await finished(label);
        return snapshot();
      };
      const bytesOf = ({ status }) => {
        const match = /^변환 완료 · (\d[\d,]*) 바이트$/.exec(status);
        assert.ok(match, status);
        return Number(match[1].replaceAll(",", ""));
      };
      const fileInput = async () => {
        await send("DOM.enable");
        const { root } = await send("DOM.getDocument");
        return (await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#source" }))
          .nodeId;
      };

      // 라이브러리 기본 호출의 출력 크기. 데모 기본 옵션의 초깃값이 라이브러리 기본값과
      // 같은지를 출력 크기로 대조한다. 입력은 데모 내장 샘플과 같은 음(44.1 kHz 모노)이다.
      await visit("/library.html", "Boolean(window.encoders)");
      const librarySizes = {};
      for (const { name } of codecs) {
        librarySizes[name] = await evaluate(`(async () => {
          const rate = 44100;
          const pcm = Float32Array.from({ length: rate }, (_, i) =>
            0.25 * Math.sin((Math.PI * i) / rate) * Math.sin((2 * Math.PI * 440 * i) / rate));
          const handle = await window.encoders.esm.loadCodec(${quote(name)});
          return (await handle.encodeAudio({ sampleRate: rate, pcm: [pcm] })).bytes.length;
        })()`);
      }

      // 숫자 칸의 `:invalid` 표시가 라이브러리가 받는 값과 같은 집합인지 대조한다. 같은 값을 라이브러리에
      // 직접 넘겨 invalid-option 여부를 구한다. 빈 칸은 옵션 생략이라 항상 받는다.
      const numberCases = [
        {
          codec: "opus",
          field: "opt-opus-bitrate",
          build: "bitrate",
          initial: "",
          values: ["", "6000", "6500", "96500", "510000", "5999", "510001", "6000.5", "-6000"],
        },
        {
          codec: "opus",
          field: "opt-opus-complexity",
          build: "complexity",
          initial: "10",
          values: ["", "0", "10", "7", "11", "-1", "3.5"],
        },
        {
          codec: "flac",
          field: "opt-flac-compression-level",
          build: "compressionLevel",
          initial: "5",
          values: ["", "0", "8", "3", "9", "-1", "3.5"],
        },
        {
          codec: "vorbis",
          field: "opt-vorbis-quality",
          build: "vbrQuality",
          initial: "3",
          values: ["", "-1", "10", "3.7", "-1.1", "10.1"],
        },
        {
          codec: "mp3",
          field: "opt-mp3-quality",
          build: "mp3Quality",
          initial: "4",
          values: ["", "0", "4.5", "9.99", "10", "-0.1", "10.5"],
        },
      ];
      const accepted = await evaluate(`(async () => {
        const builds = {
          bitrate: (v) => ({ bitrate: v }),
          complexity: (v) => ({ complexity: v }),
          compressionLevel: (v) => ({ compressionLevel: v }),
          vbrQuality: (v) => ({ vbrQuality: v }),
          mp3Quality: (v) => ({ rateControl: { mode: "vbr", quality: v } }),
        };
        const result = {};
        for (const { codec, field, build, values } of ${quote(numberCases)}) {
          const handle = await window.encoders.esm.loadCodec(codec);
          for (const text of values) {
            let ok = true;
            if (text !== "") {
              try {
                const session = await handle.createSession(
                  { channels: 1, sampleRate: 44100, ...builds[build](Number(text)) });
                session.dispose();
              } catch (error) {
                if (error.code !== "invalid-option") throw error;
                ok = false;
              }
            }
            result[field + "=" + text] = ok;
          }
        }
        return result;
      })()`);

      await visit("/", ready);
      for (const { name } of codecs) {
        await setField("format", name);
        const visible = await evaluate(`[...document.querySelectorAll("fieldset.codec-options")]
          .filter((fieldset) => getComputedStyle(fieldset).display !== "none")
          .map((fieldset) => fieldset.id)`);
        assert.deepEqual(visible, [`options-${name}`]);
        // 접힌 영역의 입력은 렌더링되지 않으므로 탭 순서와 보조 기술에서 빠진다.
        const rendered = await evaluate(`[...document.querySelectorAll(
          "fieldset.codec-options[hidden] input, fieldset.codec-options[hidden] select")]
          .filter((element) => element.offsetParent !== null).length`);
        assert.equal(rendered, 0);
      }
      const unlabeled = await evaluate(`(() => {
        const controls = [...document.querySelectorAll("#codec-options input, #codec-options select, #sample-rate")];
        return [controls.length, controls.filter((element) => element.labels.length !== 1).length];
      })()`);
      assert.ok(unlabeled[0] > 0);
      assert.equal(unlabeled[1], 0, "모든 옵션 입력에 label이 하나씩 연결돼야 한다");
      // MP3는 방식에 맞는 칸만 보인다.
      const mp3Visible = () =>
        evaluate(`["opt-mp3-kbps", "opt-mp3-quality"].map(
          (id) => document.getElementById(id).offsetParent !== null)`);
      await setField("format", "mp3");
      assert.deepEqual(await mp3Visible(), [false, true]);
      await setField("opt-mp3-mode", "cbr");
      assert.deepEqual(await mp3Visible(), [true, false]);
      await setField("opt-mp3-mode", "vbr");
      assert.deepEqual(await mp3Visible(), [false, true]);
      console.log("통과 데모 코덱별 옵션 영역 전환·접힌 입력 제외·label 연결");
      passed++;

      for (const { field, values, initial } of numberCases) {
        for (const text of values) {
          await setField(field, text);
          const state = await evaluate(`(() => {
            const element = document.getElementById(${quote(field)});
            return [element.matches(":invalid"), element.getAttribute("aria-invalid")];
          })()`);
          const ok = accepted[`${field}=${text}`];
          assert.deepEqual(
            state,
            [!ok, String(!ok)],
            `${field}=${JSON.stringify(text)}: 라이브러리는 ${ok ? "받는데" : "거부하는데"} 칸의 :invalid가 ${state[0]}`,
          );
        }
        await setField(field, initial);
      }
      console.log("통과 데모 숫자 칸의 :invalid 표시가 라이브러리가 받는 값과 일치");
      passed++;

      // 코덱 로드 뒤 옵션 검증에서 실패한 첫 요청은 진행률이 없어도 코덱이 로드된 것이다.
      // 이어지는 정상 변환에 WASM 로드 안내가 붙지 않아야 하고, 실제로 WASM 요청도 더 없어야 한다.
      const opusRequests = () => wasmRequests.filter((path) => path.includes("/opus-")).length;
      wasmRequests.length = 0;
      await setField("opt-opus-complexity", "11");
      const failedFirst = await runSample("opus", "첫 요청 옵션 오류");
      assert.equal(failedFirst.errorCode, "invalid-option");
      assert.equal(opusRequests(), 1, "첫 요청은 옵션 검증 전에 코덱을 로드해야 한다");
      await setField("opt-opus-complexity", "10");
      const afterFailure = await runSample("opus", "오류 뒤 정상 변환");
      assert.equal(afterFailure.resultHidden, false);
      assert.equal(opusRequests(), 1, "코덱은 이미 로드돼 WASM을 다시 받지 않아야 한다");
      assert.equal(afterFailure.noteHidden, true, "로드 안내가 실제 로드 여부와 같아야 한다");
      console.log("통과 데모 첫 요청이 옵션 오류로 실패한 뒤 WASM 로드 안내가 실제와 일치");
      passed++;

      // 코덱별 첫 변환 안내를 보려고 Worker가 새로 시작하는 새 페이지로 간다.
      await visit("/", ready);
      // 샘플레이트를 고정해 내장 샘플의 프레임 수를 44,100으로 맞춘다.
      await setField("sample-rate", "44100");
      for (const { name, extension: suffix } of codecs) {
        const first = await runSample(name, `기본 옵션 ${suffix}`);
        assert.equal(first.resultHidden, false);
        assert.equal(
          bytesOf(first),
          librarySizes[name],
          `${name}: 옵션을 건드리지 않은 데모 출력이 라이브러리 기본값과 달라졌다`,
        );
        assert.equal(first.noteHidden, false, "코덱의 첫 변환에는 WASM 로드 안내가 보여야 한다");
        const { stats } = first;
        assert.equal(stats.duration, "1.00 초");
        assert.equal(stats["sample-rate"], "44,100 Hz");
        assert.equal(stats.channels, "1 (모노)");
        assert.match(stats.size, /^[\d,]+ 바이트 \([\d.]+ KiB\)$/);
        assert.match(stats.bitrate, /^[\d.]+ kbps$/);
        assert.match(stats.time, /^[\d.]+ (ms|초)$/);
        assert.match(stats.speed, /^[\d.]+배속$/);
        const second = await runSample(name, `두 번째 기본 옵션 ${suffix}`);
        assert.equal(second.noteHidden, true, "두 번째 변환에는 WASM 로드 안내가 없어야 한다");
        console.log(`통과 데모 ${suffix} 기본 옵션 출력이 라이브러리 기본값과 같음·결과 수치 표시`);
        passed++;
      }

      // 옵션을 바꾼 변환. 출력 크기가 기본값과 달라지는 방향까지 확인한다.
      await setField("opt-mp3-mode", "cbr");
      await setField("opt-mp3-kbps", "64");
      const cbr = await runSample("mp3", "MP3 CBR 64");
      assert.notEqual(bytesOf(cbr), librarySizes.mp3);
      const cbrKbps = Number(/^([\d.]+) kbps$/.exec(cbr.stats.bitrate)?.[1]);
      assert.ok(cbrKbps > 50 && cbrKbps < 100, cbr.stats.bitrate);
      await setField("opt-mp3-mode", "vbr");

      await setField("opt-vorbis-quality", "-1");
      const lowVorbis = bytesOf(await runSample("vorbis", "Vorbis 품질 -1"));
      await setField("opt-vorbis-quality", "10");
      const highVorbis = bytesOf(await runSample("vorbis", "Vorbis 품질 10"));
      assert.ok(lowVorbis < highVorbis, `${lowVorbis} < ${highVorbis}`);
      await setField("opt-vorbis-quality", "3");

      await setField("opt-opus-bitrate", "6000");
      const lowOpus = bytesOf(await runSample("opus", "Opus 6000 bps"));
      await setField("opt-opus-bitrate", "128000");
      const highOpus = bytesOf(await runSample("opus", "Opus 128000 bps"));
      assert.ok(lowOpus < highOpus, `${lowOpus} < ${highOpus}`);
      await setField("opt-opus-bitrate", "");

      await setField("opt-flac-bit-depth", "24");
      const flac24 = bytesOf(await runSample("flac", "FLAC 24비트"));
      assert.ok(flac24 > librarySizes.flac, `${flac24} > ${librarySizes.flac}`);
      await setField("opt-flac-bit-depth", "16");
      console.log(
        "통과 데모 옵션을 바꾼 변환(MP3 CBR 64, Vorbis 품질, Opus 비트레이트, FLAC 24비트)",
      );
      passed++;

      // 범위 밖 옵션은 막지 않고 라이브러리의 invalid-option을 한국어로 보여 준다.
      await setField("opt-opus-complexity", "11");
      const rejected = await runSample("opus", "범위 밖 옵션");
      // Worker를 거친 오류가 EncoderError로 복원돼 code로 판별됐는지 본다.
      assert.equal(rejected.errorCode, "invalid-option");
      assert.match(rejected.status, /^옵션 값이 허용 범위를 벗어났거나 형식이 올바르지 않습니다\./);
      assert.equal(rejected.resultHidden, true);
      assert.equal(await evaluate('document.querySelector("#cancel").hidden'), true);
      await setField("opt-opus-complexity", "10");
      // 정수만 받는 칸의 소수는 내림하지 않고 거부한다.
      for (const [codec, field, initial] of [
        ["opus", "opt-opus-complexity", "10"],
        ["flac", "opt-flac-compression-level", "5"],
      ]) {
        await setField(field, "3.5");
        const fractional = await runSample(codec, `소수 입력 ${field}`);
        assert.equal(fractional.errorCode, "invalid-option", field);
        assert.equal(fractional.resultHidden, true);
        await setField(field, initial);
      }
      console.log("통과 데모 범위 밖 옵션의 한국어 오류 문구와 제어 복구");
      passed++;

      // 샘플레이트 선택. decodeAudioData가 컨텍스트 샘플레이트로 리샘플링하는지 독립적으로 확인하고,
      // 데모가 선택한 값으로 인코딩해 결과에 표시하는지 확인한다.
      const wav44 = join(tempDir, "short44.wav");
      await writeFile(wav44, monoWav(44100, 1));
      const decoded = await evaluate(`(async () => {
        const bytes = Uint8Array.from(atob(${quote(monoWav(44100, 1).toString("base64"))}), (c) => c.charCodeAt(0));
        const rates = {};
        for (const rate of [44100, 48000]) {
          const context = new AudioContext({ sampleRate: rate });
          try {
            const audio = await context.decodeAudioData(bytes.buffer.slice(0));
            rates[rate] = [context.sampleRate, audio.sampleRate, audio.length];
          } finally {
            await context.close();
          }
        }
        return rates;
      })()`);
      assert.deepEqual(decoded, {
        44100: [44100, 44100, 44100],
        48000: [48000, 48000, 48000],
      });
      for (const rate of ["48000", "44100"]) {
        await setField("sample-rate", rate);
        await send("DOM.setFileInputFiles", { files: [wav44], nodeId: await fileInput() });
        await setField("format", "flac");
        await evaluate('document.querySelector("#convert").click(); true');
        await finished(`샘플레이트 ${rate}`);
        const { stats, resultHidden } = await snapshot();
        assert.equal(resultHidden, false);
        assert.equal(stats["sample-rate"], `${Number(rate).toLocaleString("en-US")} Hz`);
        assert.equal(stats.duration, "1.00 초");
      }
      console.log("통과 데모 샘플레이트 선택(44,100·48,000 Hz)과 결과 표시, 리샘플링 확인");
      passed++;

      // Worker가 코덱 핸들을 재사용하므로, 로드 실패를 보려면 핸들이 없는 새 페이지가 필요하다.
      await visit(
        "/",
        "Boolean(document.querySelector('#source')) && document.readyState === 'complete'",
      );
      await send("DOM.enable");
      const reloaded = await send("DOM.getDocument");
      const reloadedInput = await send("DOM.querySelector", {
        nodeId: reloaded.root.nodeId,
        selector: "#source",
      });
      failDemoWasm = true;
      try {
        await evaluate('document.querySelector("#sample").click(); true');
        await waitFor(
          () => evaluate('!document.querySelector("#sample").disabled'),
          "Worker WASM 오류",
        );
        assert.equal(
          await evaluate('document.querySelector("#status").dataset.errorCode'),
          "wasm-load-failed",
        );
        const failure = await evaluate('document.querySelector("#status").textContent');
        assert.match(failure, /503|HTTP|status|response/i);
        assert.match(failure, /^인코더\(WASM\)를 불러오지 못했습니다\./);
        assert.equal(await evaluate('document.querySelector("#result").hidden'), true);
        assert.equal(await evaluate('document.querySelector("#cancel").hidden'), true);
        console.log("통과 데모 Worker WASM 오류 표시와 제어 복구");
        passed++;
      } finally {
        failDemoWasm = false;
      }

      await send("DOM.setFileInputFiles", {
        files: [join(root, "LICENSE")],
        nodeId: reloadedInput.nodeId,
      });
      await evaluate('document.querySelector("#convert").click(); true');
      await waitFor(() => evaluate('!document.querySelector("#sample").disabled'), "잘못된 파일");
      assert.equal(
        await evaluate('document.querySelector("#status").textContent'),
        "선택한 파일을 오디오로 읽을 수 없습니다.",
      );
      assert.equal(await evaluate('document.querySelector("#result").hidden'), true);
      assert.deepEqual(exceptions, []);
      passed++;
    },
  );
  console.log(`브라우저 검증 ${passed}건 통과, 실패 0건`);
} catch (error) {
  console.error(`브라우저 검증 ${passed}건 통과, 실패 1건`);
  throw error;
}
