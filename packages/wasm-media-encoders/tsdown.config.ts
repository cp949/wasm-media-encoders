import { readdirSync } from "node:fs";
import { defineConfig } from "tsdown";

// src/entries/<코덱>.ts마다 코덱별 entry를 만든다. 파일 이름이 `@cp949/wasm-media-encoders/<코덱>` 하위 경로가 된다.
// build:js는 패키지 디렉터리에서 실행하므로 경로는 cwd 기준이다.
const codecEntries = Object.fromEntries(
  readdirSync("src/entries")
    .filter((file) => file.endsWith(".ts"))
    .map((file) => [file.slice(0, -3), `src/entries/${file}`]),
);

export default defineConfig({
  entry: { index: "src/index.ts", ...codecEntries },
  platform: "neutral",
  format: "esm",
  target: "chrome75",
  minify: true,
  fixedExtension: true,
  dts: true,
  outDir: "dist/es",
});
