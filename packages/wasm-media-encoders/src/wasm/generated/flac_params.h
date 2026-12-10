// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
#ifndef GENERATED_FLAC_PARAMS_H
#define GENERATED_FLAC_PARAMS_H

#include "params_common.h"

#define CODEC_ID "flac"
#define PARAMS_SCHEMA 0xaa45a4ddu

typedef struct __attribute__((packed)) _PARAMS
{
  COMMON_PARAMS c;
  uint32_t bits_per_sample;
  uint32_t compression_level;
} PARAMS, *PPARAMS;

_Static_assert(sizeof(float) == 4 &&
               sizeof(PARAMS) == 20 &&
               offsetof(PARAMS, c) == 0 &&
               offsetof(PARAMS, bits_per_sample) == 12 &&
               offsetof(PARAMS, compression_level) == 16, "flac PARAMS ABI");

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
