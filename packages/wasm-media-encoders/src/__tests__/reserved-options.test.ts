import { expect, test } from "vitest";
import { makeLoadCodec } from "../codec-entry";
import type { CodecDefinition } from "../wasm/params";

declare const reservedSignal: CodecDefinition<{ signal?: "auto" | "voice" }>;
declare const reservedWasm: CodecDefinition<{ wasm?: string }>;
declare const allowed: CodecDefinition<{ signalType?: "auto" | "voice" }>;

// 이 파일의 핵심은 컴파일이다. `pnpm check-types`가 @ts-expect-error를 검사한다.
test("코덱 옵션이 공통 필드 이름을 쓰면 타입 오류가 난다", () => {
  const checks = [
    // @ts-expect-error `signal`은 encodeAudio의 취소용 AbortSignal과 겹친다.
    () => makeLoadCodec(reservedSignal),
    // @ts-expect-error `wasm`은 loadCodec의 옵션과 겹친다.
    () => makeLoadCodec(reservedWasm),
    // 겹치지 않는 이름은 허용한다.
    () => makeLoadCodec(allowed),
  ];
  expect(checks).toHaveLength(3);
});
