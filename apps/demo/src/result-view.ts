// 변환 결과 수치 표시. 계산과 표시 형식을 한곳에 모아 main.ts를 얇게 유지한다.

export interface EncodeStats {
  /** 인코더에 넘긴 PCM의 프레임 수. */
  frames: number;
  /** 인코더에 넘긴 PCM의 샘플레이트(Hz). 디코딩 결과가 AudioContext의 샘플레이트로 맞춰진 값이다. */
  sampleRate: number;
  channels: number;
  outputBytes: number;
  /** Worker 요청부터 응답까지. 파일 읽기와 디코딩은 넣지 않는다. */
  elapsedMs: number;
  /** 이 요청이 Worker의 WASM 로드·컴파일을 포함하는지(코덱별 첫 요청). */
  includesWasmLoad: boolean;
}

const numberFormat = new Intl.NumberFormat("ko-KR");

function text(id: string, value: string) {
  document.querySelector<HTMLElement>(`#${id}`)!.textContent = value;
}

function formatElapsed(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} 초`;
}

/** 수치를 `#result` 안의 요소에 채운다. 길이가 0이거나 시간이 0이면 나눗셈 값은 "-"로 둔다. */
export function showStats(stats: EncodeStats) {
  const seconds = stats.frames / stats.sampleRate;
  const encodeSeconds = stats.elapsedMs / 1000;
  const channelName = stats.channels === 1 ? "모노" : "스테레오";

  text("stat-duration", `${seconds.toFixed(2)} 초`);
  text("stat-sample-rate", `${numberFormat.format(stats.sampleRate)} Hz`);
  text("stat-channels", `${stats.channels} (${channelName})`);
  text(
    "stat-size",
    `${numberFormat.format(stats.outputBytes)} 바이트 (${(stats.outputBytes / 1024).toFixed(1)} KiB)`,
  );
  text(
    "stat-bitrate",
    seconds > 0 ? `${((stats.outputBytes * 8) / seconds / 1000).toFixed(1)} kbps` : "-",
  );
  text("stat-time", formatElapsed(stats.elapsedMs));
  text("stat-speed", encodeSeconds > 0 ? `${(seconds / encodeSeconds).toFixed(1)}배속` : "-");

  // 첫 요청의 시간에는 WASM 로드·컴파일이 들어 있어 이후 변환보다 길다.
  const note = document.querySelector<HTMLElement>("#stat-note")!;
  note.hidden = !stats.includesWasmLoad;
  note.textContent = stats.includesWasmLoad
    ? "이 코덱의 첫 변환이라 인코딩 시간과 배속에 WASM 로드·컴파일이 들어 있습니다."
    : "";
}
