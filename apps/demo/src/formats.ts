import type { CodecName } from "@cp949/wasm-media-encoders/codecs";

/**
 * 선택 목록에 보이는 이름. 키는 선택 목록의 값이자 `@cp949/wasm-media-encoders`의 코덱 이름이다.
 * 코덱이 아닌 `webm`과 `wav` 항목은 `main.ts`가 따로 더한다.
 * MIME과 확장자는 라이브러리의 `codecs` 메타데이터를 쓰므로 여기에 적지 않는다.
 * 코덱이 빠지면 컴파일 오류가 난다.
 */
export const labels = {
  mp3: "MP3",
  vorbis: "Ogg Vorbis",
  opus: "Ogg Opus",
  flac: "FLAC",
} as const satisfies Record<CodecName, string>;
