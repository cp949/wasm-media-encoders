import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codecs } from "./lib/codecs.mjs";

const root = import.meta.dirname + "/..";
const pkg = join(root, "packages/wasm-media-encoders");
const demo = join(root, "apps/demo/dist/assets");
const assets = readdirSync(demo);
const demoJs = assets.filter((name) => name.endsWith(".js"));
const demoCss = assets.filter((name) => name.endsWith(".css"));
assert.ok(demoJs.length && demoCss.length, "데모 JS·CSS 산출물이 필요합니다.");

const browserFiles = [
  ...readdirSync(join(pkg, "dist/es"))
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => join(pkg, "dist/es", name)),
  ...demoJs.map((name) => join(demo, name)),
];
for (const path of browserFiles) {
  const code = readFileSync(path, "utf8");
  assert.doesNotMatch(
    code,
    /\b(?:structuredClone|randomUUID|Promise\.(?:any|withResolvers)|Object\.hasOwn|\.at\(|\.findLast(?:Index)?\(|\.replaceAll\(|\.toSorted\()/,
    path,
  );
}
// import.meta.url은 Chrome 75에서 지원하며 ES2020 문법 검사에 포함한다.
execFileSync("pnpm", ["exec", "es-check", "es2020", ...browserFiles, "--module"], {
  cwd: root,
  stdio: "inherit",
});
for (const name of demoCss) {
  const css = readFileSync(join(demo, name), "utf8");
  assert.doesNotMatch(
    css,
    /@(?:layer|container|property)\b|:has\(|\b(?:color-mix|light-dark)\(|\bsubgrid\b|(?:^|[;{])inset\s*:/,
    name,
  );
}

for (const { wasmFile } of codecs) {
  const bytes = readFileSync(join(pkg, "wasm", wasmFile));
  const wasmModule = new WebAssembly.Module(bytes);
  const exports = WebAssembly.Module.exports(wasmModule);
  for (const symbol of [
    "_initialize",
    "abi_version",
    "version",
    "codec_id",
    "params_size",
    "params_schema",
    "enc_init",
    "enc_encode",
    "enc_flush",
    "enc_free",
    "enc_get_pcm",
    "enc_get_out_buf",
    "enc_patch_size",
    "enc_get_patches",
    "malloc",
    "free",
    "memory",
  ]) {
    assert.ok(
      exports.some(({ name }) => name === symbol),
      symbol,
    );
  }
  for (const { module, name, kind } of WebAssembly.Module.imports(wasmModule)) {
    assert.equal(kind, "function");
    assert.ok(
      [
        "wasi_snapshot_preview1.proc_exit",
        "wasi_snapshot_preview1.fd_write",
        // flac.wasm만 가진다. libFLAC의 FILE 경로가 참조하며 로더가 EBADF 스텁을 준다.
        "wasi_snapshot_preview1.fd_close",
        "wasi_snapshot_preview1.fd_seek",
        "wasi_snapshot_preview1.fd_read",
        "env.emscripten_notify_memory_growth",
      ].includes(module + "." + name),
      name,
    );
  }
}
console.log(
  `브라우저 산출물 JS ${browserFiles.length}개, CSS ${demoCss.length}개, WASM ABI ${codecs.length}개 검사 통과`,
);
