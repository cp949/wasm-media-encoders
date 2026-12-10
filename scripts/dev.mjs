// `pnpm dev`: 패키지를 빌드하고 데모 개발 서버를 띄운다.
// Emscripten(emcc)이 없는 호스트에서는 WASM을 빌드할 수 없다. 개발 이미지에서 빌드한 WASM이
// 이미 있으면 그것을 쓰고 JS만 다시 빌드한다. `pnpm build`와 `pnpm verify`는 이 스크립트를 거치지 않는다.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { codecs } from "./lib/codecs.mjs";

const root = join(import.meta.dirname, "..");
const library = "@cp949/wasm-media-encoders";

function run(...args) {
  const { status, error } = spawnSync("pnpm", args, { cwd: root, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

const hasEmcc = spawnSync("emcc", ["--version"], { stdio: "ignore" }).status === 0;
if (hasEmcc) {
  run("--filter", library, "build");
} else {
  const missing = codecs
    .map(({ wasmFile }) => wasmFile)
    .filter((file) => !existsSync(join(root, "packages/wasm-media-encoders/wasm", file)));
  if (missing.length > 0) {
    console.error(
      `emcc가 없고 빌드된 WASM도 없습니다(${missing.join(", ")}). ` +
        "개발 이미지에서 한 번 빌드하세요. 명령은 루트 README의 '검증' 절에 있습니다.",
    );
    process.exit(1);
  }
  // C 래퍼나 코덱 소스를 고쳤다면 이 WASM은 그 변경을 담고 있지 않다.
  console.warn(
    "emcc가 없어 WASM 빌드를 건너뜁니다. 이미 있는 wasm/*.wasm을 쓰고 JS만 빌드합니다. " +
      "C 소스를 고쳤다면 개발 이미지에서 다시 빌드하세요.",
  );
  run("--filter", library, "build:js");
}
run("--filter", "demo", "dev");
