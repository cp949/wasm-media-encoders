import type { CodecOptionsMap } from "@cp949/wasm-media-encoders";
import { codecs, type CodecName } from "@cp949/wasm-media-encoders/codecs";
import { createEncodeClient } from "@cp949/wasm-media-encoders/worker";
import { mountCodecOptions } from "./codec-options";
import EncodeWorker from "./encode.worker?worker";
import { describeError, errorCodeOf, impliesCodecLoaded } from "./error-messages";
import { labels } from "./formats";
import { showStats } from "./result-view";
import "./style.css";

const form = document.querySelector<HTMLFormElement>("form")!;
const source = document.querySelector<HTMLInputElement>("#source")!;
const format = document.querySelector<HTMLSelectElement>("#format")!;
const sampleRateSelect = document.querySelector<HTMLSelectElement>("#sample-rate")!;
const convert = document.querySelector<HTMLButtonElement>("#convert")!;
const sample = document.querySelector<HTMLButtonElement>("#sample")!;
const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
const progress = document.querySelector<HTMLProgressElement>("#progress")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const result = document.querySelector<HTMLElement>("#result")!;
const preview = document.querySelector<HTMLAudioElement>("#preview")!;
const download = document.querySelector<HTMLAnchorElement>("#download")!;

for (const name of Object.keys(codecs) as CodecName[]) {
  format.add(new Option(labels[name], name));
}

format.add(new Option("WebM Opus", "webm"));
format.add(new Option("WAV (16비트 PCM)", "wav"));

function selectedFormat() {
  return format.value as CodecName | "webm" | "wav";
}

const codecOptions = mountCodecOptions(document.querySelector<HTMLElement>("#codec-options")!);
function showCodecOptions() {
  const selected = selectedFormat();
  if (selected === "webm") codecOptions.show("opus", "WebM Opus");
  else codecOptions.show(selected === "wav" ? undefined : selected);
}
showCodecOptions();
format.addEventListener("change", showCodecOptions);

let objectUrl: string | undefined;
let activeJob: AbortController | undefined;

function readFile(file: File, signal: AbortSignal): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    reader.onabort = () => reject(new Error("변환을 취소했습니다."));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error("파일 읽기에 실패했습니다."));
    };
    reader.onerror = () => reject(new Error("파일 읽기에 실패했습니다."));
    reader.readAsArrayBuffer(file);
  });
}

async function loadAudio(file: File | undefined, context: AudioContext, signal: AbortSignal) {
  if (file) {
    const bytes = await readFile(file, signal);
    return context.decodeAudioData(bytes).catch(() => {
      throw new Error("선택한 파일을 오디오로 읽을 수 없습니다.");
    });
  }

  const tone = context.createBuffer(1, context.sampleRate, context.sampleRate);
  const pcm = tone.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) {
    const envelope = Math.sin((Math.PI * i) / pcm.length);
    pcm[i] = 0.25 * envelope * Math.sin((2 * Math.PI * 440 * i) / tone.sampleRate);
  }
  return tone;
}

// Worker는 한 번 만들어 재사용한다. 코덱 핸들도 Worker 안에서 코덱별로 한 번만 로드한다.
const client = createEncodeClient({ createWorker: () => new EncodeWorker() });

// Worker가 WASM을 이미 로드한 코덱. 이 목록에 없는 코덱의 요청 시간에는 로드·컴파일이 들어간다.
// Worker가 버려지면(`worker-failed`) 핸들도 사라지므로 목록을 비운다.
// 한계: 코덱 로드 중에 취소하면 Worker는 로드를 끝내 캐시하지만 이 목록에는 들어가지 않아,
// 다음 변환에 로드 안내가 한 번 더 붙을 수 있다. 취소는 로드 중인지 인코딩 중인지 가를 수 없어서다.
// 안내 문구에만 영향을 준다.
const loadedCodecs = new Set<CodecName>();

function encodeInWorker(
  audio: AudioBuffer,
  codec: CodecName | "wav",
  options: CodecOptionsMap[CodecName],
  signal: AbortSignal,
) {
  const { numberOfChannels, length, sampleRate } = audio;
  if (numberOfChannels !== 1 && numberOfChannels !== 2) {
    throw new Error("모노와 스테레오만 변환할 수 있습니다.");
  }

  // 변환이 끝난 뒤 입력 AudioBuffer를 다시 쓰지 않으므로 PCM 소유권을 Worker에 넘긴다.
  const pcm = Array.from({ length: numberOfChannels }, (_, i) => audio.getChannelData(i));
  const request = {
    sampleRate,
    pcm,
    transfer: true,
    signal,
    onProgress(frames: number) {
      // 진행률은 코덱 로드가 끝난 뒤에야 온다.
      if (codec !== "wav") loadedCodecs.add(codec);
      const percent = Math.min(99, Math.floor((100 * frames) / length));
      if (progress.value !== percent) progress.value = percent;
    },
  };
  return codec === "wav"
    ? client.encodeAudio({ ...request, codec })
    : client.encodeAudio({ ...options, ...request, codec });
}

function clearResult() {
  result.hidden = true;
  if (!objectUrl) return;
  preview.removeAttribute("src");
  download.removeAttribute("href");
  URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
}

function setBusy(busy: boolean) {
  source.disabled = format.disabled = sampleRateSelect.disabled = sample.disabled = busy;
  codecOptions.setDisabled(busy);
  convert.disabled = busy || !source.files?.length;
  cancel.hidden = !busy;
  progress.hidden = true;
}

async function convertAudio(file?: File) {
  const job = new AbortController();
  activeJob = job;
  clearResult();
  setBusy(true);
  delete status.dataset.errorCode;
  status.textContent = "오디오 읽는 중…";
  const selected = selectedFormat();
  const codec = selected === "webm" ? "opus" : selected;
  // 변환 중에는 입력이 잠기므로 시작 시점의 값을 한 번 읽는다.
  const options: CodecOptionsMap[CodecName] =
    selected === "webm"
      ? { ...codecOptions.read("opus"), container: "webm" }
      : codec === "wav"
        ? {}
        : codecOptions.read(codec);
  const contextRate = sampleRateSelect.value ? Number(sampleRateSelect.value) : undefined;
  let context: AudioContext | undefined;
  try {
    // decodeAudioData는 결과를 컨텍스트의 샘플레이트로 리샘플링한다. 인코딩에 쓰는 샘플레이트는
    // 원본 파일이 아니라 이 컨텍스트가 정한다. 생략하면 장치 기본값이다.
    context = new AudioContext(contextRate ? { sampleRate: contextRate } : undefined);
    const audio = await loadAudio(file, context, job.signal);
    if (job.signal.aborted) return;
    // 인코딩 요청이 PCM 버퍼를 넘기기 전에 수치 계산에 필요한 값을 잡아 둔다.
    const { length: frames, sampleRate, numberOfChannels: channels } = audio;

    progress.value = 0;
    progress.hidden = false;
    status.textContent = "변환 중…";
    const includesWasmLoad = codec !== "wav" && !loadedCodecs.has(codec);
    // 시간은 Worker 요청부터 응답까지다. 파일 읽기와 디코딩은 포함하지 않는다.
    const startedAt = performance.now();
    const encoded = await encodeInWorker(audio, codec, options, job.signal);
    const elapsedMs = performance.now() - startedAt;
    if (job.signal.aborted) return;
    if (codec !== "wav") loadedCodecs.add(codec);

    const blob = new Blob([encoded.bytes], { type: encoded.mimeType });
    objectUrl = URL.createObjectURL(blob);
    preview.src = download.href = objectUrl;
    download.download = `${file ? file.name.replace(/\.[^.]+$/, "") : "sample"}.${encoded.extension}`;
    showStats({
      frames,
      sampleRate,
      channels,
      outputBytes: blob.size,
      elapsedMs,
      includesWasmLoad,
    });
    result.hidden = false;
    status.textContent = `변환 완료 · ${blob.size.toLocaleString("ko-KR")} 바이트`;
  } catch (error) {
    const code = errorCodeOf(error);
    // Worker가 버려지면 코덱 핸들도 사라진다.
    if (code === "worker-failed") loadedCodecs.clear();
    // 옵션 검증 같은 세션 단계 오류는 코덱 로드가 끝난 뒤에 나므로, 진행률 없이 실패해도 로드된 것으로 센다.
    else if (codec !== "wav" && impliesCodecLoaded(error)) loadedCodecs.add(codec);
    if (!job.signal.aborted) {
      status.textContent = describeError(error);
      // 문구는 한국어라 검사와 보조 도구는 이 속성의 `EncoderError.code`로 분기한다.
      if (code) status.dataset.errorCode = code;
    }
  } finally {
    if (context) void context.close();
    if (activeJob === job) {
      activeJob = undefined;
      setBusy(false);
    }
  }
}

cancel.addEventListener("click", () => {
  activeJob?.abort();
  activeJob = undefined;
  setBusy(false);
  status.textContent = "변환을 취소했습니다.";
});
source.addEventListener("change", () => {
  convert.disabled = !source.files?.length;
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const file = source.files?.[0];
  if (file && !convert.disabled) void convertAudio(file);
});
sample.addEventListener("click", () => void convertAudio());
