import { expect, test, vi } from "vitest";
import { encodeAudio } from "../encode-audio";
import type { EncoderSession } from "../types";

const options = { sampleRate: 44100 };

function mockSession() {
  const session = {
    mimeType: "audio/mpeg",
    mimeTypeWithCodecs: "audio/mpeg",
    extension: "mp3",
    encode: vi.fn<EncoderSession["encode"]>().mockReturnValue(Uint8Array.of(1, 2)),
    finish: vi
      .fn<EncoderSession["finish"]>()
      .mockReturnValue({ tail: Uint8Array.of(3), patches: [] }),
    dispose: vi.fn<EncoderSession["dispose"]>(),
  } satisfies EncoderSession;
  const codec = { createSession: vi.fn().mockResolvedValue(session) };
  return {
    session,
    codec,
    run: (opts: Parameters<typeof encodeAudio>[1]) => encodeAudio(codec, opts),
  };
}

test("단발 변환은 채널 수를 추론하고 마지막 출력까지 합친 뒤 세션을 한 번 해제한다", async () => {
  const { session, codec, run } = mockSession();
  const pcm = [new Float32Array(16385), new Float32Array(16385)];

  const result = await run({ ...options, pcm });
  expect(result.bytes).toEqual(Uint8Array.of(1, 2, 1, 2, 3));
  expect(result).toMatchObject({ mimeType: "audio/mpeg", extension: "mp3" });
  expect(codec.createSession).toHaveBeenCalledWith({ ...options, channels: 2 });
  expect(
    session.encode.mock.calls.map(([channels]) => channels.map((channel) => channel.length)),
  ).toEqual([
    [16384, 16384],
    [1, 1],
  ]);
  expect(session.finish).toHaveBeenCalledTimes(1);
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

test("단발 변환은 세션이 낸 패치를 이어 붙인 결과에 적용한다", async () => {
  const { session, run } = mockSession();
  session.finish.mockReturnValue({
    tail: Uint8Array.of(3),
    patches: [
      { offset: 0, bytes: Uint8Array.of(9) },
      { offset: 1, bytes: Uint8Array.of(7, 7) },
    ],
  });

  const result = await run({ ...options, pcm: [new Float32Array(4)] });
  expect(result.bytes).toEqual(Uint8Array.of(9, 7, 7));
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

test("단발 변환은 출력이 없어 finish 청크 하나뿐이어도 패치를 적용한다", async () => {
  const { session, run } = mockSession();
  session.finish.mockReturnValue({
    tail: Uint8Array.of(3),
    patches: [{ offset: 0, bytes: Uint8Array.of(8) }],
  });

  const result = await run({ ...options, pcm: [new Float32Array(0)] });
  expect(result.bytes).toEqual(Uint8Array.of(8));
});

test("패치가 출력 범위를 벗어나면 invalid-patch로 실패하고 세션을 해제한다", async () => {
  const { session, run } = mockSession();
  session.finish.mockReturnValue({
    tail: Uint8Array.of(3),
    patches: [{ offset: 2, bytes: Uint8Array.of(1, 1) }],
  });

  await expect(run({ ...options, pcm: [new Float32Array(4)] })).rejects.toMatchObject({
    code: "invalid-patch",
  });
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

test.each(["encode", "finish"] as const)(
  "단발 변환 도중 %s가 실패해도 세션을 한 번 해제한다",
  async (method) => {
    const { session, run } = mockSession();
    const error = new Error("인코딩 실패");
    session[method].mockImplementation(() => {
      throw error;
    });

    await expect(run({ ...options, pcm: [new Float32Array(1)] })).rejects.toBe(error);
    expect(session.dispose).toHaveBeenCalledTimes(1);
    expect(session.finish).toHaveBeenCalledTimes(method === "encode" ? 0 : 1);
  },
);

test("첫 채널보다 긴 채널이 있으면 세션을 만들기 전에 invalid-pcm으로 거부한다", async () => {
  const { codec, run } = mockSession();
  const pcm = [new Float32Array(16384), new Float32Array(16385)];

  await expect(run({ ...options, pcm })).rejects.toMatchObject({ code: "invalid-pcm" });
  expect(codec.createSession).not.toHaveBeenCalled();
});

test("채널이 3개 이상이면 세션을 만들기 전에 invalid-pcm으로 거부한다", async () => {
  const { codec, run } = mockSession();
  const pcm = [new Float32Array(1), new Float32Array(1), new Float32Array(1)];

  await expect(run({ ...options, pcm })).rejects.toMatchObject({ code: "invalid-pcm" });
  expect(codec.createSession).not.toHaveBeenCalled();
});

test("단발 변환은 청크를 쓸 때마다 누적 프레임 수로 진행률을 알리고 finish 뒤에는 알리지 않는다", async () => {
  const { session, run } = mockSession();
  const events: string[] = [];
  session.encode.mockImplementation(() => {
    events.push("encode");
    return new Uint8Array(0);
  });
  session.finish.mockImplementation(() => {
    events.push("finish");
    return { tail: new Uint8Array(0), patches: [] };
  });

  await run({
    ...options,
    pcm: [new Float32Array(32769)],
    onProgress: (frames) => events.push(`progress ${frames}`),
  });

  expect(events).toEqual([
    "encode",
    "progress 16384",
    "encode",
    "progress 32768",
    "encode",
    "progress 32769",
    "finish",
  ]);
});

test("단발 변환은 진행률 콜백과 신호를 세션 옵션으로 넘기지 않는다", async () => {
  const { codec, run } = mockSession();

  await run({
    ...options,
    pcm: [new Float32Array(1)],
    onProgress: () => {},
    signal: new AbortController().signal,
  });

  expect(codec.createSession).toHaveBeenCalledWith({ ...options, channels: 1 });
});

test("단발 변환은 0프레임 입력에서 진행률을 알리지 않는다", async () => {
  const { session, run } = mockSession();
  const onProgress = vi.fn();

  const result = await run({ ...options, pcm: [new Float32Array(0)], onProgress });
  expect(result.bytes).toEqual(Uint8Array.of(3));
  expect(onProgress).not.toHaveBeenCalled();
  expect(session.encode).not.toHaveBeenCalled();
});

test("진행률 콜백이 예외를 던지면 그 예외로 거부하고 세션을 한 번 해제한다", async () => {
  const { session, run } = mockSession();
  const error = new Error("진행률 처리 실패");

  await expect(
    run({
      ...options,
      pcm: [new Float32Array(1)],
      onProgress: () => {
        throw error;
      },
    }),
  ).rejects.toBe(error);
  expect(session.finish).not.toHaveBeenCalled();
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

test("이미 취소된 신호는 세션을 만들기 전에 aborted로 거부한다", async () => {
  const { codec, run } = mockSession();
  const controller = new AbortController();
  controller.abort();

  const error = await run({
    ...options,
    pcm: [new Float32Array(1)],
    signal: controller.signal,
  }).catch((e) => e);
  expect(error).toMatchObject({ code: "aborted", name: "AbortError" });
  expect(codec.createSession).not.toHaveBeenCalled();
});

test("인코딩 도중 취소하면 aborted로 거부하고 세션을 해제하며 finish를 부르지 않는다", async () => {
  const { session, run } = mockSession();
  const controller = new AbortController();
  session.encode.mockImplementation(() => {
    controller.abort();
    return new Uint8Array(0);
  });

  await expect(
    run({ ...options, pcm: [new Float32Array(16384 * 3)], signal: controller.signal }),
  ).rejects.toMatchObject({ code: "aborted" });
  expect(session.encode).toHaveBeenCalledTimes(1);
  expect(session.finish).not.toHaveBeenCalled();
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

test("신호가 있으면 30 ms 넘게 걸린 뒤 이벤트 루프에 양보해 다른 task가 취소할 수 있다", async () => {
  const { session, run } = mockSession();
  const controller = new AbortController();
  // 블록 하나가 30 ms를 넘기게 만든다. 양보 뒤 다른 task가 abort()를 부른다.
  session.encode.mockImplementation(() => {
    const until = performance.now() + 35;
    while (performance.now() < until);
    return new Uint8Array(0);
  });
  setTimeout(() => controller.abort(), 0);

  await expect(
    run({ ...options, pcm: [new Float32Array(16384 * 6)], signal: controller.signal }),
  ).rejects.toMatchObject({ code: "aborted" });
  // 양보하지 않았다면 6블록을 모두 처리한 뒤에야 abort가 보였을 것이다.
  expect(session.encode.mock.calls.length).toBeLessThan(6);
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

test("finish가 실패하면 세션을 한 번 해제하고 그 오류로 거부한다", async () => {
  const { session, run } = mockSession();
  const error = new Error("finish 실패");
  session.finish.mockImplementation(() => {
    throw error;
  });

  await expect(run({ ...options, pcm: [new Float32Array(4)] })).rejects.toBe(error);
  expect(session.dispose).toHaveBeenCalledTimes(1);
});
