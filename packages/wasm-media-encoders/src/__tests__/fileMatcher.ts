import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect } from "vitest";

export function expectFile(received: Buffer, filename: string) {
  const expected = readFileSync(resolve(__dirname, "__snapshots__", filename));
  expect(received.equals(expected), filename).toBe(true);
}
