import { afterEach, describe, expect, test, vi } from "vitest";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import {
  createEncodeClient,
  serveEncoder,
  type CodecLoaders,
  type WorkerLike,
} from "../entries/worker";
import { encodeAudio } from "../encode-audio";
import { loaders } from "../index";
import type { EncoderSession, LoadedCodec } from "../types";

const sampleRate = 44100;
const tone = (frames: number) => [
  Float32Array.from({ length: frames }, (_, i) => Math.sin(i * 0.05) / 3),
];

// Worker 한 개를 Node의 MessagePort 한 쌍으로 흉내 낸다. 서버는 port2, 클라이언트는 port1을 쓴다.
function createPair(serverLoaders: CodecLoaders) {
  const { port1, port2 } = new MessageChannel();
  serveEncoder(serverLoaders, port2 as never);
  const terminate = vi.fn(() => port1.close());
  const worker: WorkerLike = {
    postMessage: (message, transfer) => port1.postMessage(message, transfer as never),
    addEventListener: ((type: string, listener: (event: never) => void) =>
      port1.addEventListener(type, listener as never)) as WorkerLike["addEventListener"],
    terminate,
  };
  return { worker, port1, port2, terminate };
}

const ports: MessagePort[] = [];
afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

function makeClient(serverLoaders: CodecLoaders = loaders as never) {
  const pair = createPair(serverLoaders);
  ports.push(pair.port1, pair.port2);
  const createWorker = vi.fn(() => pair.worker);
  return { ...pair, createWorker, client: createEncodeClient({ createWorker }) };
}

// 세션 생성·해제와 인코딩 호출 순서를 기록하는 mp3 로더.
function recordingLoaders(events: string[], options: { finishError?: Error } = {}): CodecLoaders {
  return {
    mp3: async () => {
      const real = (await loaders.mp3()) as LoadedCodec<never>;
      let count = 0;
      // 서버가 부르는 encodeAudio가 기록용 createSession을 거치도록 같은 객체에 묶는다.
      const wrapped: LoadedCodec<never> = {
        ...real,
        encodeAudio: (encodeOptions: never) => encodeAudio(wrapped, encodeOptions as never),
        async createSession(sessionOptions: never) {
          const session: EncoderSession = await real.createSession(sessionOptions);
          const id = ++count;
          events.push(`create ${id}`);
          return {
            ...session,
            encode: (pcm: readonly Float32Array[]) => session.encode(pcm),
            finish() {
              if (options.finishError) throw options.finishError;
              return session.finish();
            },
            dispose() {
              events.push(`dispose ${id}`);
              session.dispose();
            },
          };
        },
      } as unknown as LoadedCodec<never>;
      return wrapped;
    },
  };
}

describe("Worker 클라이언트와 서버", () => {
  test("Worker에서 인코딩한 결과가 메인 스레드의 encodeAudio와 같다", async () => {
    const { client } = makeClient();
    const pcm = tone(sampleRate);
    const viaWorker = await client.encodeAudio({ codec: "mp3", sampleRate, pcm });
    const direct = await (await loaders.mp3()).encodeAudio({ sampleRate, pcm });
    expect(Buffer.from(viaWorker.bytes).equals(Buffer.from(direct.bytes))).toBe(true);
    expect(viaWorker).toMatchObject({ mimeType: "audio/mpeg", extension: "mp3" });
  });

  test("코덱별 옵션을 Worker로 전달한다", async () => {
    const { client } = makeClient();
    const result = await client.encodeAudio({
      codec: "flac",
      sampleRate,
      pcm: tone(2000),
      patchable: false,
    });
    expect(result.extension).toBe("flac");
  });

  test("Opus의 signalType은 취소용 signal과 별개로 Worker에 전달된다", async () => {
    const { client } = makeClient();
    const pcm = tone(48000);
    const controller = new AbortController();
    const viaWorker = await client.encodeAudio({
      codec: "opus",
      sampleRate: 48000,
      pcm,
      oggSerialNo: 1,
      signalType: "music",
      signal: controller.signal,
    });
    const handle = await loaders.opus();
    const direct = await handle.encodeAudio({
      sampleRate: 48000,
      pcm,
      oggSerialNo: 1,
      signalType: "music",
    });
    expect(Buffer.from(viaWorker.bytes).equals(Buffer.from(direct.bytes))).toBe(true);
  });

  test("진행률을 누적 프레임 수로 받는다", async () => {
    const { client } = makeClient();
    const frames: number[] = [];
    await client.encodeAudio({
      codec: "vorbis",
      sampleRate,
      pcm: tone(16384 * 2 + 10),
      onProgress: (value) => frames.push(value),
    });
    expect(frames).toEqual([16384, 32768, 32778]);
  });

  test("코덱 핸들은 이름별로 한 번만 로드해 요청 사이에 재사용한다", async () => {
    const load = vi.fn(loaders.mp3);
    const { client } = makeClient({ mp3: load as never });
    await client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(1000) });
    await client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(1000) });
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("서버가 모르는 코덱은 unsupported-codec으로 복원한다", async () => {
    const { client } = makeClient({});
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(10) }),
    ).rejects.toMatchObject({ code: "unsupported-codec" });
  });

  test("서버의 EncoderError를 code와 message 그대로 복원한다", async () => {
    const { client } = makeClient();
    await expect(
      client.encodeAudio({
        codec: "mp3",
        sampleRate,
        pcm: tone(10),
        rateControl: { mode: "cbr", kbps: 1 } as never,
      }),
    ).rejects.toMatchObject({ name: "EncoderError", code: "invalid-option" });
  });

  test("코덱 로드가 실패하면 캐시하지 않고 다음 요청에서 다시 시도한다", async () => {
    let attempts = 0;
    const { client } = makeClient({
      mp3: async () => {
        if (++attempts === 1) throw new Error("로드 실패");
        return loaders.mp3() as never;
      },
    });
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(10) }),
    ).rejects.toMatchObject({ code: "worker-failed" });
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(10) }),
    ).resolves.toBeDefined();
    expect(attempts).toBe(2);
  });

  test("전송을 켜면 pcm의 ArrayBuffer를 넘기고 같은 버퍼를 공유한 채널도 한 번만 넘긴다", async () => {
    const { client } = makeClient();
    const buffer = new Float32Array(2000).buffer;
    const pcm = [new Float32Array(buffer, 0, 1000), new Float32Array(buffer, 4000, 1000)];
    await client.encodeAudio({ codec: "mp3", sampleRate, pcm, transfer: true });
    expect(buffer.byteLength).toBe(0);
  });

  test("전송을 켜지 않으면 호출자의 버퍼를 그대로 둔다", async () => {
    const { client } = makeClient();
    const pcm = tone(1000);
    await client.encodeAudio({ codec: "mp3", sampleRate, pcm });
    expect(pcm[0].byteLength).toBe(4000);
  });
});

describe("취소", () => {
  test("이미 취소한 신호는 Worker를 만들지 않고 aborted로 거부한다", async () => {
    const { client, createWorker } = makeClient();
    const controller = new AbortController();
    controller.abort();
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(10), signal: controller.signal }),
    ).rejects.toMatchObject({ code: "aborted", name: "AbortError" });
    expect(createWorker).not.toHaveBeenCalled();
  });

  test("인코딩 도중 취소하면 즉시 aborted로 거부하고 서버가 세션을 해제한다", async () => {
    const events: string[] = [];
    const { client } = makeClient(recordingLoaders(events));
    const controller = new AbortController();
    const result = client.encodeAudio({
      codec: "mp3",
      sampleRate,
      // 블록이 많아 서버가 양보 지점을 지날 때까지 계속 처리한다.
      pcm: tone(16384 * 200),
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    await expect(result).rejects.toMatchObject({ code: "aborted" });
    await vi.waitFor(() => expect(events).toContain("dispose 1"));
  });

  test("취소한 요청의 세션 해제가 끝난 뒤에 같은 Worker의 다음 요청이 세션을 만든다", async () => {
    const events: string[] = [];
    const { client } = makeClient(recordingLoaders(events));
    const controller = new AbortController();
    const first = client.encodeAudio({
      codec: "mp3",
      sampleRate,
      pcm: tone(16384 * 200),
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    await expect(first).rejects.toMatchObject({ code: "aborted" });
    // 취소 직후 같은 Worker에 다음 요청을 보낸다.
    const second = await client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(5000) });
    expect(second.bytes.byteLength).toBeGreaterThan(0);
    expect(events).toEqual(["create 1", "dispose 1", "create 2", "dispose 2"]);
  });

  test("대기 중에 취소한 요청은 세션을 만들지 않는다", async () => {
    const events: string[] = [];
    const { client } = makeClient(recordingLoaders(events));
    const running = client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(16384 * 4) });
    const controller = new AbortController();
    const queued = client.encodeAudio({
      codec: "mp3",
      sampleRate,
      pcm: tone(1000),
      signal: controller.signal,
    });
    controller.abort();
    await expect(queued).rejects.toMatchObject({ code: "aborted" });
    await running;
    // 취소된 요청이 처리될 기회를 준다.
    await client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(100) });
    expect(events).toEqual(["create 1", "dispose 1", "create 2", "dispose 2"]);
  });

  test("취소한 뒤 도착하는 늦은 응답은 무시한다", async () => {
    const { client } = makeClient();
    const controller = new AbortController();
    const result = client.encodeAudio({
      codec: "mp3",
      sampleRate,
      pcm: tone(1000),
      signal: controller.signal,
    });
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: "aborted" });
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(1000) }),
    ).resolves.toBeDefined();
  });
});

describe("실패 처리", () => {
  test("finish가 던져도 서버가 세션을 해제하고 오류를 돌려준다", async () => {
    const events: string[] = [];
    const finishError = new Error("finish 실패");
    const { client } = makeClient(recordingLoaders(events, { finishError }));
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(1000) }),
    ).rejects.toMatchObject({ code: "worker-failed", message: "finish 실패" });
    expect(events).toEqual(["create 1", "dispose 1"]);
  });

  test("Worker 오류가 나면 진행 중인 모든 요청을 worker-failed로 거부하고 다음 요청에서 Worker를 다시 만든다", async () => {
    const { client, port1, createWorker, terminate } = makeClient();
    const a = client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(16384 * 20) });
    const b = client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(16384 * 20) });
    // 브라우저의 Worker는 'error' 이벤트를 내는데, MessagePort 대신 이벤트를 직접 보낸다.
    port1.dispatchEvent(Object.assign(new Event("error"), { message: "boom" }));
    await expect(a).rejects.toMatchObject({ code: "worker-failed" });
    await expect(b).rejects.toMatchObject({ code: "worker-failed" });
    expect(terminate).toHaveBeenCalledTimes(1);

    // 새 Worker로 다음 요청이 성공한다.
    const second = makeClient();
    createWorker.mockImplementation(() => second.worker);
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(1000) }),
    ).resolves.toBeDefined();
    expect(createWorker).toHaveBeenCalledTimes(2);
  });

  test("terminate는 진행 중인 요청을 worker-failed로 거부한다", async () => {
    const { client, terminate } = makeClient();
    const pending = client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(16384 * 20) });
    client.terminate();
    await expect(pending).rejects.toMatchObject({ code: "worker-failed" });
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  test("Worker를 만들지 못하면 worker-failed로 거부한다", async () => {
    const client = createEncodeClient({
      createWorker: () => {
        throw new Error("생성 실패");
      },
    });
    await expect(
      client.encodeAudio({ codec: "mp3", sampleRate, pcm: tone(10) }),
    ).rejects.toMatchObject({ code: "worker-failed" });
  });
});
