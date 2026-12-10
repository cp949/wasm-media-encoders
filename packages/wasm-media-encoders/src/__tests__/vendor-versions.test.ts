import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const vendorVersions = JSON.parse(
  readFileSync(new URL("../../vendor-versions.json", import.meta.url), "utf8"),
) as Record<"opus" | "flac", { commit: string }>;

// 서브모듈의 체크아웃 커밋. 태그가 없는 얕은 clone에서도 읽힌다. git 메타데이터가 없으면(tarball) undefined다.
function submoduleCommit(path: string): string | undefined {
  try {
    return execFileSync(
      "git",
      ["-C", new URL(path, import.meta.url).pathname, "rev-parse", "HEAD"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
  } catch {
    return undefined;
  }
}

const submodules = [
  ["opus", "../wasm/opus/opus-src"],
  ["flac", "../wasm/flac/flac-src"],
] as const;

// Makefile은 libopus 버전을 vendor-versions.json에서 받고 git은 쓰지 않는다. 서브모듈을 올리고 JSON을 고치지 않으면
// 빌드는 옛 vendor 문자열을 그대로 만들고 vendor 문자열 테스트도 같은 JSON과 비교해 통과한다. 이 테스트가 그 누락을 잡는다.
describe("vendor-versions.json", () => {
  test.each(submodules)("%s 서브모듈의 커밋이 고정한 커밋과 같다", (name, path) => {
    const actual = submoduleCommit(path);
    // 소스를 git 없이 받은 환경에서는 비교할 수 없다. 이 경우 vendor 문자열 테스트만 적용된다.
    if (actual === undefined) return;
    expect(
      actual,
      `${name} 서브모듈을 올렸다면 vendor-versions.json의 ${name}(버전 또는 문자열)과 commit을 함께 바꾼다`,
    ).toBe(vendorVersions[name].commit);
  });
});
