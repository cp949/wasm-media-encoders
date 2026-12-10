// packages/wasm-media-encoders/codecs.json에서 코덱 사실을 쓰는 파일을 생성한다.
//
//   node scripts/generate-codecs.mjs          생성 파일을 쓴다.
//   node scripts/generate-codecs.mjs --check  쓰지 않고 디스크와 비교한다. 다르면 종료 코드 1.
//
// 생성 파일은 저장소에 커밋한다. 타입 검사와 테스트가 빌드 없이 동작해야 하기 때문이다.
// 설계: docs/design/04-api-redesign.md
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(root, "packages/wasm-media-encoders");
const spec = JSON.parse(readFileSync(join(pkgDir, "codecs.json"), "utf8"));
const check = process.argv.includes("--check");

const header =
  "생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.";
const fieldTypes = {
  u32: { c: "uint32_t", size: 4 },
  i32: { c: "int32_t", size: 4 },
  f32: { c: "float", size: 4 },
};

const names = Object.keys(spec.codecs).sort();
const snake = (name) => name.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase());
const upperSnake = (name) => snake(name).toUpperCase();
const pascal = (name) => name[0].toUpperCase() + name.slice(1);

function validate() {
  for (const field of spec.common.fields) check1(field, "common");
  for (const name of names) {
    const codec = spec.codecs[name];
    if (!/^[a-z0-9]+$/.test(name)) throw new Error(`코덱 이름이 올바르지 않습니다: ${name}`);
    for (const key of ["mimeType", "mimeTypeWithCodecs", "extension", "fields"]) {
      if (codec[key] === undefined) throw new Error(`${name}: ${key}가 없습니다.`);
    }
    const seen = new Set(spec.common.fields.map(({ name }) => name));
    for (const field of codec.fields) {
      check1(field, name);
      if (seen.has(field.name)) throw new Error(`${name}: 필드 이름이 겹칩니다: ${field.name}`);
      seen.add(field.name);
    }
  }
}

function check1(field, owner) {
  if (!fieldTypes[field.type])
    throw new Error(`${owner}.${field.name}: 알 수 없는 타입 ${field.type}`);
  if (!/^[a-z][A-Za-z0-9]*$/.test(field.name))
    throw new Error(`${owner}: 필드 이름이 올바르지 않습니다: ${field.name}`);
  if (field.enum) checkEnum(field, owner);
}

// C 래퍼는 enum 범위를 `값 < ${필드}_COUNT`로 검사한다. 값이 0부터 빠짐없이 이어져야 그 검사가 맞는다.
function checkEnum({ name: field, type, enum: values }, owner) {
  const where = `${owner}.${field}`;
  if (type !== "u32") throw new Error(`${where}: enum 필드는 u32여야 합니다.`);
  const entries = Object.entries(values);
  if (entries.length === 0) throw new Error(`${where}: enum 값이 비어 있습니다.`);
  for (const [key] of entries) {
    if (!/^[a-z][a-z0-9]*$/.test(key))
      throw new Error(`${where}: enum 키가 올바르지 않습니다: ${key}`);
    // 생성되는 `${필드}_COUNT` 상수와 겹친다.
    if (key === "count") throw new Error(`${where}: enum 키로 count를 쓸 수 없습니다.`);
  }
  const numbers = entries.map(([, value]) => value).sort((a, b) => a - b);
  numbers.forEach((value, index) => {
    if (value !== index)
      throw new Error(
        `${where}: enum 값은 0부터 빠짐없이 이어져야 합니다. 받은 값: ${numbers.join(", ")}`,
      );
  });
}

// 필드를 순서대로 이어 붙인다. 패딩은 없다(C 구조체는 packed).
function layoutOf(name) {
  const fields = [...spec.common.fields, ...spec.codecs[name].fields];
  let offset = 0;
  const placed = fields.map((field) => {
    const placedField = { ...field, offset };
    offset += fieldTypes[field.type].size;
    return placedField;
  });
  return { fields: placed, size: offset };
}

// 필드 이름·순서·타입·enum 값을 이은 정규 문자열의 FNV-1a 32비트 해시.
// 크기가 같은 재배치나 enum 번호 변경도 잡는다.
function schemaOf(name) {
  const text = layoutOf(name)
    .fields.map(({ name: field, type, enum: values }) => {
      const members = values
        ? "{" +
          Object.entries(values)
            .map(([key, value]) => `${key}=${value}`)
            .join(",") +
          "}"
        : "";
      return `${field}:${type}${members}`;
    })
    .join(",");
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(`${name}|${text}`)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash;
}

const hex = (value) => "0x" + value.toString(16).padStart(8, "0");

function codecInfoTs() {
  const entries = names.map((name) => {
    const { mimeType, mimeTypeWithCodecs, extension } = spec.codecs[name];
    return `  ${name}: { name: ${JSON.stringify(name)}, mimeType: ${JSON.stringify(mimeType)}, mimeTypeWithCodecs: ${JSON.stringify(mimeTypeWithCodecs)}, extension: ${JSON.stringify(extension)} },`;
  });
  return `// ${header}

/** 코덱별 메타데이터. WASM 경로를 포함하지 않아 이 파일만 import해도 번들에 WASM이 들어가지 않는다. */
export const codecs = {
${entries.join("\n")}
} as const;

export type CodecName = keyof typeof codecs;
`;
}

function layoutsTs() {
  const layouts = names.map((name) => {
    const { fields, size } = layoutOf(name);
    const body = fields
      .map(
        ({ name: field, type, offset }) =>
          `      ${field}: { offset: ${offset}, type: ${JSON.stringify(type)} },`,
      )
      .join("\n");
    return `  ${name}: {\n    size: ${size},\n    schema: ${hex(schemaOf(name))},\n    fields: {\n${body}\n    },\n  },`;
  });
  const enums = names
    .map((name) => {
      const withEnums = spec.codecs[name].fields.filter(({ enum: values }) => values);
      if (withEnums.length === 0) return undefined;
      const body = withEnums
        .map(({ name: field, enum: values }) => `    ${field}: ${JSON.stringify(values)},`)
        .join("\n");
      return `  ${name}: {\n${body}\n  },`;
    })
    .filter(Boolean);
  // IDE와 .d.ts에서 읽히도록 키를 리터럴 유니온으로 풀어 쓴다.
  const enumTypes = names.flatMap((name) =>
    spec.codecs[name].fields
      .filter(({ enum: values }) => values)
      .map(({ name: field, enum: values }) => {
        const union = Object.keys(values)
          .map((key) => JSON.stringify(key))
          .join(" | ");
        return `/** \`${name}\`의 \`${field}\` 값 이름. */\nexport type ${pascal(name)}${pascal(field)} = ${union};`;
      }),
  );
  return `// ${header}

/** \`COMMON_PARAMS.flags\`의 비트. */
export const commonFlags = ${JSON.stringify(spec.common.flags)} as const;

/** 코덱별 C \`PARAMS\` 구조체의 배치. 필드는 little-endian이고 패딩이 없다. */
export const layouts = {
${layouts.join("\n")}
} as const;

/** 값 집합이 있는 필드의 이름별 숫자 값. C 열거형과 같다. */
export const enums = {
${enums.join("\n")}
} as const;

${enumTypes.join("\n\n")}
`;
}

function registryTs() {
  const imports = names.map((name) => `import { ${name}Codec } from "../codecs/${name}";`);
  const types = names.map(
    (name) => `import type { ${pascal(name)}Options } from "../codecs/${name}-options";`,
  );
  const map = names.map((name) => `  ${name}: ${pascal(name)}Options;`);
  const loaders = names.map((name) => `  ${name}: makeLoadCodec(${name}Codec),`);
  return `// ${header}

import { makeLoadCodec } from "../codec-entry";
${imports.join("\n")}
${types.join("\n")}

/** 코덱 이름별 코덱 옵션 타입. */
export interface CodecOptionsMap {
${map.join("\n")}
}

/**
 * 코덱 이름별 \`loadCodec\`. 이 파일을 import한 번들에는 모든 코덱의 WASM 경로가 들어간다.
 * \`serveEncoder()\`에 그대로 넘길 수 있다.
 */
export const loaders = {
${loaders.join("\n")}
} as const;
`;
}

function codecDefinitionTs(name) {
  return `// ${header}
import { codecs } from "../generated/codec-info";
import { layouts } from "../generated/layouts";
import { readDefaultWasm } from "./default-wasm";
import { ${name}Options } from "./${name}-options";
import type { CodecDefinition } from "../wasm/params";
import type { ${pascal(name)}Options } from "./${name}-options";

/** ${name} 코덱 정의. 이 파일을 import한 번들에만 ${name}.wasm 경로가 들어간다. */
export const ${name}Codec: CodecDefinition<${pascal(name)}Options> = {
  info: codecs.${name},
  layout: layouts.${name},
  serialize: ${name}Options.serialize,
  loadDefaultWasm: () => readDefaultWasm(new URL("../../wasm/${name}.wasm", import.meta.url)),
};
`;
}

function entryTs(name) {
  return `// ${header}
import { makeCodecEntry } from "../codec-entry";
import { ${name}Codec } from "../codecs/${name}";

export const { loadCodec, codec } = makeCodecEntry(${name}Codec);
export { applyPatches } from "../patches";
export { EncoderError } from "../errors";
export type * from "../types";
export type * from "../codecs/${name}-options";
`;
}

function paramsHeader(name) {
  const { fields } = layoutOf(name);
  const own = fields.slice(spec.common.fields.length);
  const members = own.map(({ name: field, type }) => `  ${fieldTypes[type].c} ${snake(field)};`);
  const asserts = [
    `sizeof(PARAMS) == ${layoutOf(name).size}`,
    "offsetof(PARAMS, c) == 0",
    ...fields
      .slice(spec.common.fields.length)
      .map(({ name: field, offset }) => `offsetof(PARAMS, ${snake(field)}) == ${offset}`),
  ].join(" &&\n               ");
  const enums = own
    .filter(({ enum: values }) => values)
    .map(({ name: field, enum: values }) => {
      const items = Object.entries(values)
        .map(([key, value]) => `${upperSnake(field)}_${upperSnake(key)} = ${value}`)
        .concat(`${upperSnake(field)}_COUNT = ${Object.keys(values).length}`)
        .join(", ");
      return `// PARAMS.${snake(field)}의 값. *_COUNT는 값의 개수이고 유효한 값은 *_COUNT 미만이다.\nenum { ${items} };`;
    });
  return `// ${header}
#ifndef GENERATED_${name.toUpperCase()}_PARAMS_H
#define GENERATED_${name.toUpperCase()}_PARAMS_H

#include "params_common.h"

#define CODEC_ID ${JSON.stringify(name)}
#define PARAMS_SCHEMA ${hex(schemaOf(name))}u

typedef struct __attribute__((packed)) _PARAMS
{
  COMMON_PARAMS c;
${members.join("\n")}
} PARAMS, *PPARAMS;

_Static_assert(sizeof(float) == 4 &&
               ${asserts}, "${name} PARAMS ABI");
${enums.length ? "\n" + enums.join("\n") + "\n" : ""}
// JS는 로드할 때 이 값을 생성된 배치와 대조한다. 다르면 enc_init 전에 로드를 거부한다.
EMSCRIPTEN_KEEPALIVE
uint32_t params_size(void)
{
	return sizeof(PARAMS);
}

EMSCRIPTEN_KEEPALIVE
uint32_t params_schema(void)
{
	return PARAMS_SCHEMA;
}

// JS의 코덱 이름과 같은 문자열이다.
EMSCRIPTEN_KEEPALIVE
char *codec_id(void)
{
	return CODEC_ID;
}

#endif
`;
}

function commonHeader() {
  const common = layoutOf(names[0]).fields.slice(0, spec.common.fields.length);
  const commonSize = common.reduce((sum, { type }) => sum + fieldTypes[type].size, 0);
  const members = common.map(({ name, type }) => `  ${fieldTypes[type].c} ${snake(name)};`);
  const asserts = [
    `sizeof(COMMON_PARAMS) == ${commonSize}`,
    ...common.map(({ name, offset }) => `offsetof(COMMON_PARAMS, ${snake(name)}) == ${offset}`),
  ].join(" &&\n               ");
  const flags = Object.entries(spec.common.flags)
    .map(([key, value]) => `PARAM_FLAG_${upperSnake(key)} = ${value}`)
    .join(", ");
  return `// ${header}
#ifndef GENERATED_PARAMS_COMMON_H
#define GENERATED_PARAMS_COMMON_H

#include <stddef.h>
#include <stdint.h>

typedef struct __attribute__((packed)) _COMMON_PARAMS
{
${members.join("\n")}
} COMMON_PARAMS, *PCOMMON_PARAMS;

_Static_assert(${asserts}, "COMMON_PARAMS ABI");

// COMMON_PARAMS.flags의 비트.
enum { ${flags} };

#endif
`;
}

function codecsMk() {
  return `# ${header}
wasm_output := ${names.map((name) => `${name}.wasm`).join(" ")}
`;
}

function packageJson() {
  const path = join(pkgDir, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  const entry = (name) => ({
    types: `./dist/es/${name}.d.mts`,
    default: `./dist/es/${name}.mjs`,
  });
  pkg.exports = {
    ".": entry("index"),
    "./codecs": entry("codecs"),
    "./worker": entry("worker"),
    ...Object.fromEntries(names.map((name) => [`./${name}`, entry(name)])),
    ...Object.fromEntries(names.map((name) => [`./wasm/${name}.wasm`, `./wasm/${name}.wasm`])),
  };
  return JSON.stringify(pkg, null, 2) + "\n";
}

function format(path, text) {
  if (!/\.(ts|json)$/.test(path)) return text;
  return execFileSync("pnpm", ["exec", "oxfmt", `--stdin-filepath=${path}`], {
    cwd: root,
    input: text,
    encoding: "utf8",
  });
}

validate();

/** 상대 경로(패키지 기준) → 내용. */
const outputs = new Map([
  ["src/generated/codec-info.ts", codecInfoTs()],
  ["src/generated/layouts.ts", layoutsTs()],
  ["src/generated/registry.ts", registryTs()],
  ["src/wasm/generated/params_common.h", commonHeader()],
  ["codecs.mk", codecsMk()],
  ["package.json", packageJson()],
]);
for (const name of names) {
  outputs.set(`src/codecs/${name}.ts`, codecDefinitionTs(name));
  outputs.set(`src/entries/${name}.ts`, entryTs(name));
  outputs.set(`src/wasm/generated/${name}_params.h`, paramsHeader(name));
}

const stale = [];
for (const [path, text] of outputs) {
  const file = join(pkgDir, path);
  const content = format(relative(root, file), text);
  const current = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  if (current === content) continue;
  stale.push(path);
  if (!check) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

// 코덱에서 빠진 항목의 생성 파일이 남지 않게 한다. 손으로 쓴 entry(codecs, worker)는 건드리지 않는다.
for (const [dir, suffix] of [["src/wasm/generated", "_params.h"]]) {
  for (const file of readdirSync(join(pkgDir, dir))) {
    const name = file.slice(0, -suffix.length);
    if (file.endsWith(suffix) && file !== "params_common.h" && !names.includes(name)) {
      stale.push(`${dir}/${file}`);
      if (!check) rmSync(join(pkgDir, dir, file));
    }
  }
}

if (check) {
  if (stale.length > 0) {
    console.error(
      `생성 파일이 codecs.json과 다릅니다. pnpm gen:codecs를 실행하세요:\n${stale.map((path) => `  ${path}`).join("\n")}`,
    );
    process.exit(1);
  }
  console.log(`생성 파일 ${outputs.size}개가 codecs.json과 일치합니다.`);
} else {
  console.log(
    stale.length > 0
      ? `갱신: ${stale.join(", ")}`
      : `생성 파일 ${outputs.size}개가 이미 최신입니다.`,
  );
}
