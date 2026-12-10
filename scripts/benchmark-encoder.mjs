import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { waitFor, withChromium } from "./lib/chromium.mjs";
import { codecs } from "./lib/codecs.mjs";

const root = resolve(import.meta.dirname, "..");
const demo = join(root, "apps/demo/dist");
const library = join(root, "packages/wasm-media-encoders");
const requests = [];
const workerFiles = (await readdir(join(demo, "assets"))).filter((name) =>
  /^encode\.worker-.+\.js$/.test(name),
);
assert.equal(workerFiles.length, 1, "production Worker 산출물 1개가 필요합니다.");
const workerPath = "/assets/" + workerFiles[0];
// 측정에만 PCM 왕복과 WASM 메모리 관찰을 추가한다. 코덱 구현과 Worker의 인코딩 경로는 production 파일을 그대로 실행한다.
const workerProbe = `
  let memory;
  let request;
  self.addEventListener("message", event => {
    if (event.data.type === "encode") request = event.data;
  });
  // 세션마다 인스턴스를 만들므로 마지막으로 만든 인스턴스의 메모리가 측정 대상이다.
  const instantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = async (...args) => {
    const output = await instantiate(...args);
    const instance = output instanceof WebAssembly.Instance ? output : output.instance;
    memory = instance.exports.memory;
    return output;
  };
  const post = self.postMessage.bind(self);
  self.postMessage = (message, transfer) => {
    if (message.type !== "done") return post(message, transfer);
    post({ ...message, pcm: request.pcm, wasmBytes: memory.buffer.byteLength },
      [...transfer, ...request.pcm.map(channel => channel.buffer)]);
  };
`;

// 측정 페이지를 만들고, 측정용 Worker 요청에만 probe를 붙이고, 모든 요청 경로를 기록한다.
async function route({ path, search }) {
  requests.push(path);
  if (path === "/bench.html") {
    return {
      type: "text/html; charset=utf-8",
      body: "<!doctype html><meta charset=utf-8><title>인코딩 측정</title>",
    };
  }
  if (path === workerPath && search === "?benchmark") {
    return { type: "text/javascript", body: workerProbe + (await readFile(join(demo, path))) };
  }
  return undefined;
}

// 측정마다 새 브라우저를 띄운다. renderer를 하나로 묶어 그 프로세스의 최대 RSS를 읽는다.
function withBrowser(path, operation) {
  return withChromium(
    { roots: { "/": demo }, route, args: ["--renderer-process-limit=1"] },
    async (page) => {
      await page.visit(path, "document.readyState === 'complete'");
      return operation(page);
    },
  );
}

function readTaskSeconds(metrics) {
  const value = metrics.find((metric) => metric.name === "TaskDuration")?.value;
  assert.ok(Number.isFinite(value));
  return value;
}

function median(values) {
  return values.slice().sort((left, right) => left - right)[Math.floor(values.length / 2)];
}

const chunkFrames = 16384;
const cases = [];

const gzipBytes = (bytes) => gzipSync(bytes).byteLength;

function assetInfo(path, bytes) {
  return {
    path,
    bytes: bytes.length,
    gzipBytes: gzipBytes(bytes),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

const wasm = {};
for (const { extension, wasmFile } of codecs) {
  const path = "wasm/" + wasmFile;
  wasm[extension] = assetInfo(path, await readFile(join(library, path)));
}

const demoResult = await withBrowser("/", async ({ evaluate, product }) => {
  const initial = requests.splice(0);
  const conversions = {};
  for (const { name: codec, wasmFile } of codecs) {
    await evaluate(
      `document.querySelector("#format").value = "${codec}"; document.querySelector("#sample").click(); true`,
    );
    await waitFor(
      () =>
        evaluate(
          '!document.querySelector("#sample").disabled && !document.querySelector("#result").hidden',
        ),
      `데모 ${codec} 변환`,
    );
    conversions[codec] = requests.splice(0);
    assert.equal(conversions[codec].filter((path) => path.endsWith(".wasm")).length, 1);
    assert.match(
      conversions[codec].find((path) => path.endsWith(".wasm")),
      new RegExp(`^/assets/${wasmFile.replace(/\.wasm$/, "")}-`),
    );
  }
  assert.ok(!initial.some((path) => path.endsWith(".wasm") || path === workerPath));
  const scriptBytes = [];
  for (const path of initial.filter((path) => path.endsWith(".js"))) {
    scriptBytes.push(assetInfo(path, await readFile(join(demo, path))));
  }
  assert.ok(scriptBytes.length);
  return {
    product,
    initial,
    conversions,
    scriptBytes,
    worker: assetInfo(workerPath, await readFile(join(demo, workerPath))),
    wasm,
  };
});

for (const { name, extension: codec, sampleRate } of codecs) {
  for (const seconds of [1, 60, 600]) {
    cases.push(
      await withBrowser("/bench.html", async ({ evaluate, send, browserSend }) => {
        await send("Performance.enable");
        const pcmBytes = await evaluate(`(() => {
          const length = ${seconds * sampleRate};
          const left = new Float32Array(length);
          const right = new Float32Array(length);
          let state = 123456789;
          for (let frame = 0; frame < length; frame++) {
            state = (Math.imul(1664525, state) + 1013904223) | 0;
            const noise = state / 2147483648 * 0.02;
            left[frame] = Math.sin(frame * 2 * Math.PI * 440 / ${sampleRate}) * 0.2 + noise;
            right[frame] = Math.sin(frame * 2 * Math.PI * 660 / ${sampleRate}) * 0.15 - noise;
          }
          window.pcm = [left, right];
          return left.byteLength + right.byteLength;
        })()`);
        assert.equal(pcmBytes, seconds * sampleRate * 8);
        const measurements = [];
        for (let run = 0; run < 4; run++) {
          const before = readTaskSeconds((await send("Performance.getMetrics")).metrics);
          const result = await evaluate(`new Promise((resolve, reject) => {
            const start = performance.now();
            const worker = new Worker(${JSON.stringify(workerPath + "?benchmark")});
            worker.onerror = event => {
              worker.terminate();
              reject(new Error(event.message));
            };
            worker.onmessage = ({ data }) => {
              if (data.type === "progress") return;
              if (data.type === "error") {
                worker.terminate();
                reject(new Error(data.message));
                return;
              }
              if (data.type === "done") {
                worker.terminate();
                window.pcm = data.pcm;
                const blob = new Blob([data.bytes], { type: data.mimeType });
                resolve({ elapsedMs: performance.now() - start, outputBytes: blob.size,
                  wasmPeakBytes: data.wasmBytes });
              }
            };
            const codec = "${name}";
            worker.postMessage({ type: "encode", id: 1, codec, options: { sampleRate: ${sampleRate} }, pcm },
              pcm.map(channel => channel.buffer));
          })`);
          const after = readTaskSeconds((await send("Performance.getMetrics")).metrics);
          assert.ok(result.elapsedMs > 0 && result.outputBytes > 0 && result.wasmPeakBytes > 0);
          assert.ok(after > before);
          measurements.push({ ...result, mainTaskMs: (after - before) * 1000 });
        }

        const { processInfo } = await browserSend("SystemInfo.getProcessInfo");
        const renderers = processInfo.filter((item) => item.type === "renderer");
        assert.equal(renderers.length, 1, JSON.stringify(processInfo));
        const status = await readFile(`/proc/${renderers[0].id}/status`, "utf8");
        const peakRssKiB = Number(status.match(/^VmHWM:\s+(\d+)\s+kB/m)?.[1]);
        assert.ok(peakRssKiB > 0);
        const [first, ...warm] = measurements;
        return {
          codec,
          sampleRate,
          seconds,
          pcmBytes,
          first,
          warm,
          peakRssKiB,
          warmAudioSecondsPerSecond: (seconds * 1000) / median(warm.map((item) => item.elapsedMs)),
          warmMedianMainTaskMs: median(warm.map((item) => item.mainTaskMs)),
          wasmPeakBytes: Math.max(...measurements.map((item) => item.wasmPeakBytes)),
        };
      }),
    );
    console.error(`측정 완료 ${process.env.CHROME_MAJOR} ${codec} ${seconds}초`);
  }
}
assert.equal(cases.length, codecs.length * 3);
console.log(
  JSON.stringify(
    {
      commit: process.env.BENCH_COMMIT,
      cpu: cpus()[0].model,
      chunkFrames,
      demo: demoResult,
      cases,
    },
    null,
    2,
  ),
);
