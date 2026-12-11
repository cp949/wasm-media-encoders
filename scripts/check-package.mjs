import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codecs } from "./lib/codecs.mjs";
import { thirdParty } from "./lib/third-party.mjs";

const root = join(import.meta.dirname, "..");
const pkg = join(root, "packages/wasm-media-encoders");
const consumer = mkdtempSync(join(tmpdir(), "wasm-media-consumer-"));

try {
  const [archive] = JSON.parse(
    execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", consumer], {
      cwd: pkg,
      encoding: "utf8",
    }),
  );
  const installed = join(consumer, "node_modules/@cp949/wasm-media-encoders");
  mkdirSync(installed, { recursive: true });
  execFileSync("tar", [
    "-xzf",
    join(consumer, archive.filename),
    "--strip-components=1",
    "-C",
    installed,
  ]);

  const { exports, name, publishConfig } = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8"),
  );
  // 스코프 패키지는 기본이 비공개 게시라 publishConfig가 빠지면 공개 설치가 막힌다.
  assert.equal(name, "@cp949/wasm-media-encoders");
  assert.equal(publishConfig?.access, "public");
  // 코덱 목록은 codecs.json이 원본이고 생성물은 `pnpm check:generated`가 검사한다.
  // 여기서는 packed 결과가 목록과 같은 entry·WASM·exports를 담는지 확인한다.
  for (const { name, wasmFile } of codecs) {
    assert.ok(
      readFileSync(join(pkg, "src/codecs", name + ".ts"), "utf8").includes(`wasm/${wasmFile}"`),
      `src/codecs/${name}.ts에 wasm/${wasmFile} 경로가 있어야 합니다.`,
    );
    assert.ok(existsSync(join(pkg, "wasm", wasmFile)), `wasm/${wasmFile}가 필요합니다.`);
  }
  assert.deepEqual(
    Object.keys(exports).sort(),
    [
      ".",
      "./codecs",
      "./worker",
      ...codecs.map(({ name }) => `./${name}`),
      ...codecs.map(({ wasmFile }) => `./wasm/${wasmFile}`),
    ].sort(),
  );
  const entryFiles = Object.values(exports).flatMap((entry) =>
    typeof entry === "string" ? [entry] : Object.values(entry),
  );
  const files = archive.files.map(({ path }) => path).sort();
  const isSharedChunk = (path) => /^dist\/es\/[\w-]+-[a-f0-9]{8}\.(?:mjs|d\.mts)$/.test(path);
  assert.deepEqual(
    files.filter((path) => !isSharedChunk(path)),
    [
      "LICENSE",
      "README.md",
      "THIRD-PARTY-LICENSES",
      "package.json",
      ...entryFiles.map((path) => path.slice(2)),
    ].sort(),
  );

  // 제3자 라이선스 고지는 서브모듈의 라이선스 원문을 그대로 담고, 코덱 목록의 WASM이 모두 어느 항목에 속해야 한다.
  const normalize = (text) => text.replace(/\s+/g, " ").trim();
  const notice = readFileSync(join(installed, "THIRD-PARTY-LICENSES"), "utf8");
  const normalizedNotice = normalize(notice);
  for (const { name, wasmFiles, licenseFiles } of thirdParty) {
    assert.ok(
      wasmFiles.every((file) => codecs.some(({ wasmFile }) => wasmFile === file)),
      `${name}: 코덱 목록에 없는 WASM이 있습니다.`,
    );
    assert.ok(
      notice.includes(`${name} (${wasmFiles.join(", ")})`),
      `${name}: 고지 파일 제목이 목록과 다릅니다.`,
    );
    for (const file of licenseFiles) {
      assert.ok(
        normalizedNotice.includes(normalize(readFileSync(join(root, file), "utf8"))),
        `${name}: ${file}의 원문이 THIRD-PARTY-LICENSES와 다릅니다.`,
      );
    }
  }
  for (const { name, wasmFile } of codecs) {
    assert.ok(
      thirdParty.some(({ wasmFiles }) => wasmFiles.includes(wasmFile)),
      `${name}: ${wasmFile}에 들어가는 제3자 코드가 고지 목록에 없습니다.`,
    );
  }
  assert.ok(notice.includes("Emscripten"), "Emscripten 런타임 고지가 필요합니다.");

  // 코덱별 entry의 정적 import 그래프에는 다른 코덱의 코드와 WASM 경로가 없어야 한다.
  // 있으면 소비 앱이 쓰지 않는 코덱의 JS와 WASM 파일까지 번들에 들어간다.
  // `markers`는 그 코덱에만 있는 문자열이다. MIME은 Ogg 컨테이너를 쓰는 코덱끼리 겹치므로 쓰지 않는다.
  const isolation = codecs.map(({ name, wasmFile }) => ({
    entry: name,
    markers: [wasmFile],
  }));
  const importGraph = (entryFile) => {
    const seen = new Set();
    const pending = [entryFile];
    let text = "";
    for (let file = pending.pop(); file; file = pending.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(join(installed, "dist/es", file), "utf8");
      text += source;
      // from "./x", import "./x", import("./x") 세 형태를 모두 따라간다.
      for (const [, target] of source.matchAll(
        /(?:from|import)\s*\(?\s*["']\.\/([^"']+\.mjs)["']/g,
      )) {
        pending.push(target);
      }
    }
    return text;
  };
  for (const { entry, markers } of isolation) {
    const graph = importGraph(`${entry}.mjs`);
    for (const marker of markers) {
      assert.ok(graph.includes(marker), `${entry} entry에 ${marker}가 있어야 합니다.`);
    }
    for (const other of isolation.filter((codec) => codec.entry !== entry)) {
      for (const marker of other.markers) {
        assert.ok(
          !graph.includes(marker),
          `${entry} entry가 ${other.entry}의 ${marker}를 포함합니다.`,
        );
      }
    }
  }
  const rootGraph = importGraph("index.mjs");
  for (const marker of isolation.flatMap((codec) => codec.markers)) {
    assert.ok(rootGraph.includes(marker), `기본 entry에 ${marker}가 있어야 합니다.`);
    // 메타데이터 entry와 Worker entry는 코덱을 고르지 않으므로 어떤 WASM 경로도 가지면 안 된다.
    for (const entry of ["codecs", "worker"]) {
      assert.ok(
        !importGraph(`${entry}.mjs`).includes(marker),
        `${entry} entry가 ${marker}를 포함합니다.`,
      );
    }
  }

  writeFileSync(
    join(consumer, "check.mjs"),
    `
    import assert from "node:assert/strict";
    import { readFile } from "node:fs/promises";
    import * as api from "@cp949/wasm-media-encoders";
    import * as metadata from "@cp949/wasm-media-encoders/codecs";
    import * as worker from "@cp949/wasm-media-encoders/worker";
${codecs.map(({ name }) => `    import * as ${name} from "@cp949/wasm-media-encoders/${name}";`).join("\n")}
    assert.deepEqual(Object.keys(api).sort(), ["EncoderError", "applyPatches", "codecs", "encodeWav", "loadCodec", "loaders"]);
    assert.deepEqual(Object.keys(metadata), ["codecs"]);
    assert.deepEqual(Object.keys(worker).sort(), ["EncoderError", "createEncodeClient", "serveEncoder"]);
    assert.deepEqual(Object.keys(api.codecs), ${JSON.stringify(codecs.map(({ name }) => name))});
    assert.deepEqual(Object.keys(api.loaders), Object.keys(api.codecs));
    const codecs = [
${codecs.map(({ name, mimeType, mimeTypeWithCodecs, extension, wasmFile, sampleRate }) => `      ["${name}", ${name}, ${JSON.stringify({ mimeType, mimeTypeWithCodecs, extension })}, "${wasmFile}", ${sampleRate}],`).join("\n")}
    ];
    for (const [index, [name, entry, info, file, sampleRate]] of codecs.entries()) {
      assert.deepEqual(Object.keys(entry).sort(), ["EncoderError", "applyPatches", "codec", "loadCodec"]);
      assert.deepEqual({ ...api.codecs[name] }, { name, ...info });
      assert.deepEqual({ ...entry.codec }, { name, ...info });
      const pcm = [new Float32Array(sampleRate)];
      const wasm = await readFile(new URL(import.meta.resolve("@cp949/wasm-media-encoders/wasm/" + file)));
      for (const handle of [await api.loadCodec(name, { wasm }), await entry.loadCodec({ wasm }), await entry.loadCodec()]) {
        assert.equal(handle.name, name);
        assert.equal(handle.mimeType, info.mimeType);
        const session = await handle.createSession({ channels: 1, sampleRate });
        try {
          assert.equal(session.mimeType, info.mimeType);
          assert.equal(session.extension, info.extension);
          const chunk = session.encode(pcm);
          const { tail, patches } = session.finish();
          assert.ok(chunk.length + tail.length > 0);
          assert.ok(Array.isArray(patches));
          if (name === "mp3" || name === "flac") assert.ok(patches.length > 0, name + " 패치");
          // 청크 목록에 적용한 결과가 이어 붙인 출력에 적용한 결과와 같아야 한다.
          const chunks = [chunk, tail];
          const joined = new Uint8Array(chunk.length + tail.length);
          joined.set(chunk);
          joined.set(tail, chunk.length);
          api.applyPatches(chunks, patches);
          entry.applyPatches(joined, patches);
          assert.deepEqual(new Uint8Array(await new Blob(chunks).arrayBuffer()), joined);
        } finally {
          session.dispose();
        }
        const encoded = await handle.encodeAudio({ sampleRate, pcm });
        assert.ok(encoded.bytes instanceof Uint8Array && encoded.bytes.length > 0);
        assert.equal(encoded.mimeTypeWithCodecs, info.mimeTypeWithCodecs);
      }
      const wrong = codecs[(index + 1) % codecs.length][0];
      await assert.rejects(api.loadCodec(wrong, { wasm }), (error) =>
        error instanceof api.EncoderError && error.code === "wasm-incompatible" && /incorrect WASM/.test(error.message));
    }
    await assert.rejects(api.loadCodec("aac"), (error) => error.code === "unsupported-codec");
  `,
  );
  writeFileSync(
    join(consumer, "types.mts"),
    `
    import { applyPatches, encodeWav, loadCodec, EncoderError, codecs, type EncodeWavOptions, type EncodedAudio, type EncoderSession, type LoadedCodec, type WasmSource } from "@cp949/wasm-media-encoders";
    import { loadCodec as loadMp3, codec as mp3Info } from "@cp949/wasm-media-encoders/mp3";
    import { loadCodec as loadVorbis } from "@cp949/wasm-media-encoders/vorbis";
    import { codecs as metadata, type CodecName } from "@cp949/wasm-media-encoders/codecs";
    import { createEncodeClient, serveEncoder } from "@cp949/wasm-media-encoders/worker";
    const sampleRate = 44100;
    const pcm = [new Float32Array(sampleRate)];
    const wasm: WasmSource = new Uint8Array();
    const names: CodecName[] = Object.keys(metadata) as CodecName[];
    const extension: string = codecs.vorbis.extension;
    const mimeType: string = mp3Info.mimeType;
    async function toBlob(): Promise<Blob> {
      const mp3: LoadedCodec<{ rateControl?: unknown }> = await loadCodec("mp3", { wasm });
      const encoded: EncodedAudio = await mp3.encodeAudio({ sampleRate, pcm, patchable: false });
      const vorbis = await loadVorbis();
      const session: EncoderSession = await vorbis.createSession({ channels: 1, sampleRate, vbrQuality: 3 });
      const chunks = [session.encode(pcm)];
      const { tail, patches } = session.finish();
      chunks.push(tail);
      applyPatches(chunks, patches);
      applyPatches(tail, patches);
      applyPatches(chunks as readonly Uint8Array[], patches);
      // @ts-expect-error 문자열은 출력이 아니다.
      applyPatches("output", patches);
      return new Blob([encoded.bytes, ...chunks, String(patches.length)], { type: encoded.mimeType });
    }
    async function mp3Only() {
      const codec = await loadMp3();
      return codec.encodeAudio({ sampleRate, pcm, rateControl: { mode: "vbr", quality: 2 } });
    }
    const client = createEncodeClient({ createWorker: () => new Worker("worker.js") });
    const wav: EncodeWavOptions = { sampleRate, pcm };
    const wavOutput: Promise<EncodedAudio> = encodeWav(wav);
    client.encodeAudio({ codec: "wav", ...wav });
    client.encodeAudio({ codec: "opus", sampleRate: 48000, pcm, container: "webm", bitrateMode: "cbr", signalType: "music", signal: new AbortController().signal });
    // Worker 파일에서는 스코프를 생략한다. MessagePort 같은 같은 모양의 객체도 받는다.
    declare const port: MessagePort;
    serveEncoder({ mp3: loadMp3, wav: async () => ({ encodeAudio: encodeWav }) });
    serveEncoder({ mp3: loadMp3 }, port);
    function isAbort(error: unknown) {
      return error instanceof EncoderError && error.code === "aborted";
    }
    // @ts-expect-error WebM 옵션은 Opus에서만 받는다.
    loadVorbis().then((codec) => codec.encodeAudio({ sampleRate, pcm, container: "webm" }));
    // @ts-expect-error WAV는 단발 API에서 패치를 받지 않는다.
    encodeWav({ ...wav, patchable: false });
    // @ts-expect-error Vorbis 핸들에는 MP3의 비트레이트 옵션이 없다.
    loadVorbis().then((codec) => codec.encodeAudio({ sampleRate, pcm, rateControl: { mode: "cbr", kbps: 128 } }));
    // @ts-expect-error MP3 VBR은 kbps 대신 quality를 받는다.
    loadCodec("mp3").then((codec) => codec.encodeAudio({ sampleRate, pcm, rateControl: { mode: "vbr", kbps: 128 } }));
    // @ts-expect-error 목록에 없는 코덱 이름이다.
    loadCodec("aac");
    void [names, extension, mimeType, toBlob, mp3Only, isAbort];
  `,
  );
  execFileSync(process.execPath, [join(consumer, "check.mjs")], { stdio: "inherit" });
  execFileSync(
    "pnpm",
    [
      "exec",
      "tsc",
      "--strict",
      "--noEmit",
      "--module",
      "NodeNext",
      "--lib",
      "es2022,dom",
      join(consumer, "types.mts"),
    ],
    { cwd: root, stdio: "inherit" },
  );
  console.log(
    `tarball ESM 엔트리 ${codecs.length + 3}개, 타입 선언, WASM 경로 ${codecs.length}개, 코덱 메타데이터, exports 일치, 코덱별 entry 격리, /codecs·/worker의 WASM 경로 부재 검증 통과`,
  );

  const readme = readFileSync(join(installed, "README.md"), "utf8");
  // README의 코덱 메타데이터 표는 손으로 쓴다. codecs.json과 같은 행 집합인지 비교한다.
  const section = readme.split(/^## 코덱 메타데이터$/m)[1]?.split(/^## /m)[0];
  assert.ok(section, "README에 '## 코덱 메타데이터' 절이 필요합니다.");
  const tableRows = section.split(/\r?\n/).filter((line) => line.startsWith("| `"));
  const expectedRows = codecs.map(
    ({ name, mimeType, mimeTypeWithCodecs, extension }) =>
      `| \`${name}\` | \`${mimeType}\` | \`${mimeTypeWithCodecs}\` | \`${extension}\` |`,
  );
  assert.deepEqual(
    tableRows.sort(),
    expectedRows.sort(),
    "README의 코덱 메타데이터 표가 codecs.json과 다릅니다.",
  );
  const examples = Array.from(readme.matchAll(/^```js\r?\n([\s\S]*?)^```$/gm));
  assert.ok(examples.length > 0, "검증할 README JavaScript 예제가 필요합니다.");
  for (const [index, [, source]] of examples.entries()) {
    const example = join(consumer, `readme-${index + 1}.mjs`);
    writeFileSync(example, source);
    execFileSync(process.execPath, [example], { cwd: consumer, stdio: "inherit" });
  }
  assert.ok(readFileSync(join(consumer, "tone.mp3")).length > 0);
  assert.ok(readFileSync(join(consumer, "custom.mp3")).length > 0);
  const webm = readFileSync(join(consumer, "tone.webm"));
  assert.equal(webm.readUInt32BE(0), 0x1a45dfa3);
  // 1초 모노 16비트 WAV: 헤더 44바이트 + 44100프레임 × 2바이트.
  assert.equal(readFileSync(join(consumer, "tone.wav")).length, 44 + 44100 * 2);
  console.log(`설치한 tarball로 README JavaScript 예제 ${examples.length}건 실행 통과`);
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
