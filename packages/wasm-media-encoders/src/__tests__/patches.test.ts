import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { applyPatches } from "../patches";

describe("applyPatches", () => {
  const patch = (offset: number, ...bytes: number[]) => ({
    offset,
    bytes: Uint8Array.of(...bytes),
  });

  test("패치를 순서대로 적용하고 겹치면 뒤의 패치가 이긴다", () => {
    const output = Uint8Array.of(1, 1, 1, 1, 1);
    applyPatches(output, [patch(0, 9, 9, 9), patch(2, 7, 7, 7)]);
    expect([...output]).toEqual([9, 9, 7, 7, 7]);
  });

  test("범위를 벗어난 패치가 하나라도 있으면 아무것도 쓰지 않는다", () => {
    const output = Uint8Array.of(1, 1, 1);
    expect(() => applyPatches(output, [patch(0, 9), patch(2, 8, 8)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
    expect([...output]).toEqual([1, 1, 1]);
  });

  test.each([-1, 1.5, NaN, Infinity])("offset %s를 거부한다", (offset) => {
    expect(() => applyPatches(new Uint8Array(4), [patch(offset, 1)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });

  test("패치가 없으면 출력을 바꾸지 않는다", () => {
    const output = Uint8Array.of(4, 5);
    applyPatches(output, []);
    expect([...output]).toEqual([4, 5]);
  });

  test("출력 끝까지 닿는 패치는 허용하고 끝을 넘으면 거부한다", () => {
    const output = Uint8Array.of(1, 1, 1);
    applyPatches(output, [patch(1, 5, 6)]);
    expect([...output]).toEqual([1, 5, 6]);
    expect(() => applyPatches(output, [patch(1, 5, 6, 7)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
    expect(() => applyPatches(output, [patch(4, 1)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });

  test("길이 0인 패치는 범위 안(끝 위치 포함)이면 아무것도 쓰지 않는다", () => {
    const output = Uint8Array.of(1, 2);
    applyPatches(output, [patch(0), patch(2)]);
    expect([...output]).toEqual([1, 2]);
    expect(() => applyPatches(output, [patch(3)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });
});

describe("applyPatches 청크 목록", () => {
  const patch = (offset: number, ...bytes: number[]) => ({
    offset,
    bytes: Uint8Array.of(...bytes),
  });
  const filled = (length: number, value = 0) => new Uint8Array(length).fill(value);
  const flatten = (chunks: readonly Uint8Array[]) => chunks.flatMap((chunk) => [...chunk]);

  test("청크 하나 안의 패치는 그 청크를 제자리에서 고친다", () => {
    const chunks = [filled(2, 1), filled(4, 1)];
    const second = chunks[1];
    applyPatches(chunks, [patch(3, 9, 9)]);
    expect(flatten(chunks)).toEqual([1, 1, 1, 9, 9, 1]);
    expect(chunks[1]).toBe(second);
  });

  test("청크 경계에 걸친 패치를 나눠서 쓴다", () => {
    const chunks = [filled(2, 1), filled(2, 1), filled(2, 1)];
    applyPatches(chunks, [patch(1, 7, 8, 9, 6)]);
    expect(chunks.map((chunk) => [...chunk])).toEqual([
      [1, 7],
      [8, 9],
      [6, 1],
    ]);
  });

  test("경계 바로 앞에서 끝나는 패치와 바로 뒤에서 시작하는 패치는 이웃 청크를 건드리지 않는다", () => {
    const chunks = [filled(3, 1), filled(3, 1)];
    applyPatches(chunks, [patch(1, 5, 5), patch(3, 6)]);
    expect(chunks.map((chunk) => [...chunk])).toEqual([
      [1, 5, 5],
      [6, 1, 1],
    ]);
  });

  test("길이 0인 청크가 섞여 있어도 위치를 청크 길이의 합으로 센다", () => {
    const chunks = [filled(0), filled(2, 1), filled(0), filled(0), filled(2, 1), filled(0)];
    applyPatches(chunks, [patch(1, 7, 8)]);
    expect(flatten(chunks)).toEqual([1, 7, 8, 1]);
    expect(chunks[1][1]).toBe(7);
    expect(chunks[4][0]).toBe(8);
  });

  test("패치가 여러 개이고 겹치면 반환된 순서대로 적용한다", () => {
    const chunks = [filled(2, 1), filled(2, 1), filled(2, 1)];
    applyPatches(chunks, [patch(0, 9, 9, 9, 9), patch(1, 7, 7, 7, 7)]);
    expect(flatten(chunks)).toEqual([9, 7, 7, 7, 7, 1]);
  });

  test("범위를 벗어난 패치가 하나라도 있으면 어떤 청크에도 쓰지 않는다", () => {
    const chunks = [filled(2, 1), filled(0), filled(2, 1)];
    expect(() => applyPatches(chunks, [patch(1, 9, 9), patch(3, 8, 8)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
    expect(flatten(chunks)).toEqual([1, 1, 1, 1]);
  });

  test("범위의 기준은 청크 길이의 합이다", () => {
    const chunks = [filled(2, 1), filled(3, 1)];
    applyPatches(chunks, [patch(4, 5)]);
    expect(flatten(chunks)).toEqual([1, 1, 1, 1, 5]);
    expect(() => applyPatches(chunks, [patch(4, 5, 5)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });

  test.each([-1, 1.5, NaN])("청크 목록에서도 offset %s를 거부한다", (offset) => {
    const chunks = [filled(4, 1)];
    expect(() => applyPatches(chunks, [patch(offset, 1)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
    expect(flatten(chunks)).toEqual([1, 1, 1, 1]);
  });

  test("빈 패치 목록은 청크를 바꾸지 않는다", () => {
    const chunks = [filled(2, 1), filled(2, 2)];
    applyPatches(chunks, []);
    expect(flatten(chunks)).toEqual([1, 1, 2, 2]);
  });

  test("청크가 없으면 패치가 없을 때만 통과한다", () => {
    applyPatches([], []);
    applyPatches([], [patch(0)]);
    expect(() => applyPatches([], [patch(0, 1)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });

  test("청크가 모두 비어 있어도 같은 규칙을 따른다", () => {
    const chunks = [filled(0), filled(0)];
    applyPatches(chunks, []);
    expect(() => applyPatches(chunks, [patch(0, 1)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });

  test("청크 목록과 이어 붙인 버퍼에 적용한 결과가 같다", () => {
    const patches = [patch(0, 1, 2, 3, 4, 5), patch(6, 9, 9, 9), patch(3, 7, 7, 7, 7, 7, 7)];
    for (const sizes of [[10], [1, 9], [5, 5], [2, 0, 3, 5], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]]) {
      const chunks = sizes.map((size) => filled(size, 1));
      const whole = filled(10, 1);
      applyPatches(chunks, patches);
      applyPatches(whole, patches);
      expect(flatten(chunks), `청크 ${sizes}`).toEqual([...whole]);
    }
  });

  test("한 바이트 청크 여러 개에 걸친 긴 패치를 쓴다", () => {
    const chunks = Array.from({ length: 6 }, () => filled(1, 1));
    applyPatches(chunks, [patch(1, 2, 3, 4, 5)]);
    expect(flatten(chunks)).toEqual([1, 2, 3, 4, 5, 1]);
  });
});

describe("applyPatches 입력 판별", () => {
  const patch = (offset: number, ...bytes: number[]) => ({
    offset,
    bytes: Uint8Array.of(...bytes),
  });

  test("Buffer는 청크 목록이 아니라 한 버퍼로 다룬다", () => {
    const output = Buffer.alloc(4, 1);
    applyPatches(output, [patch(1, 9, 9)]);
    expect([...output]).toEqual([1, 9, 9, 1]);
  });

  test("Buffer 청크의 목록도 받는다", () => {
    const chunks = [Buffer.alloc(2, 1), Buffer.alloc(2, 1)];
    applyPatches(chunks, [patch(1, 9, 9)]);
    expect(chunks.map((chunk) => [...chunk])).toEqual([
      [1, 9],
      [9, 1],
    ]);
  });

  test("다른 realm의 Uint8Array와 배열도 같은 규칙으로 판별한다", () => {
    const foreignBytes = runInNewContext("new Uint8Array([1, 1, 1, 1])") as Uint8Array;
    expect(foreignBytes).not.toBeInstanceOf(Uint8Array);
    applyPatches(foreignBytes, [patch(1, 9, 9)]);
    expect([...foreignBytes]).toEqual([1, 9, 9, 1]);

    const foreignList = runInNewContext(
      "[new Uint8Array([1, 1]), new Uint8Array([1, 1])]",
    ) as Uint8Array[];
    expect(foreignList).not.toBeInstanceOf(Array);
    applyPatches(foreignList, [patch(1, 9, 9)]);
    expect(foreignList.map((chunk) => [...chunk])).toEqual([
      [1, 9],
      [9, 1],
    ]);
  });

  test("바이트 오프셋이 0이 아닌 Uint8Array 뷰는 뷰의 범위 안에서만 쓴다", () => {
    const backing = new Uint8Array(8).fill(1);
    const view = backing.subarray(2, 6);
    applyPatches(view, [patch(0, 9), patch(3, 8)]);
    expect([...backing]).toEqual([1, 1, 9, 1, 1, 8, 1, 1]);
    expect(() => applyPatches(view, [patch(4, 1)])).toThrowError(
      expect.objectContaining({ code: "invalid-patch" }),
    );
  });
});
