// 손으로 만든 최소 WASM. 실제 코덱 없이 ABI·식별자·파라미터 배치 검사만 통과/실패시킨다.

function uleb(value: number): number[] {
  const bytes: number[] = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (value !== 0);
  return bytes;
}

function sleb(value: number): number[] {
  const bytes: number[] = [];
  for (;;) {
    const byte = value & 0x7f;
    value >>= 7;
    if ((value === 0 && !(byte & 0x40)) || (value === -1 && byte & 0x40)) {
      bytes.push(byte);
      return bytes;
    }
    bytes.push(byte | 0x80);
  }
}

const section = (id: number, payload: number[]) => [id, ...uleb(payload.length), ...payload];
const vec = (items: number[][]) => [...uleb(items.length), ...items.flat()];
const text = (value: string) => [
  ...uleb(value.length),
  ...Array.from(value, (c) => c.charCodeAt(0)),
];

export interface HandmadeWasmOptions {
  codecId: string;
  abiVersion: number;
  paramsSize: number;
  /** C의 uint32_t 값. */
  paramsSchema: number;
  /** false면 `_initialize` export를 만들지 않는다. */
  initialize?: boolean;
}

/**
 * `memory`, `abi_version`, `codec_id`, `params_size`, `params_schema`, `_initialize`만 export한다.
 * 인코더 export(`enc_*`)가 없으므로 세션은 만들 수 없고 로드 시점의 검사만 통과한다.
 */
export function buildHandmadeWasm(options: HandmadeWasmOptions): Uint8Array<ArrayBuffer> {
  const withInitialize = options.initialize ?? true;
  const constFunction = (value: number) => {
    const body = [0x00, 0x41, ...sleb(value | 0), 0x0b];
    return [...uleb(body.length), ...body];
  };
  const exports = [
    [...text("memory"), 0x02, 0],
    [...text("abi_version"), 0x00, 0],
    [...text("codec_id"), 0x00, 1],
    [...text("params_size"), 0x00, 2],
    [...text("params_schema"), 0x00, 3],
    ...(withInitialize ? [[...text("_initialize"), 0x00, 4]] : []),
  ];
  const types = vec([
    [0x60, 0x00, 0x01, 0x7f],
    [0x60, 0x00, 0x00],
  ]);
  const functions = vec([[0], [0], [0], [0], ...(withInitialize ? [[1]] : [])]);
  const codes = vec([
    constFunction(options.abiVersion),
    constFunction(0),
    constFunction(options.paramsSize),
    constFunction(options.paramsSchema),
    ...(withInitialize ? [[0x02, 0x00, 0x0b]] : []),
  ]);
  const idBytes = [...Array.from(options.codecId, (c) => c.charCodeAt(0)), 0];
  const data = vec([[0x00, 0x41, 0x00, 0x0b, ...uleb(idBytes.length), ...idBytes]]);
  return Uint8Array.from([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...section(1, types),
    ...section(3, functions),
    ...section(5, vec([[0x00, 0x01]])),
    ...section(7, vec(exports)),
    ...section(10, codes),
    ...section(11, data),
  ]);
}
