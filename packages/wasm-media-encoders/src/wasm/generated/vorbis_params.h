// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
#ifndef GENERATED_VORBIS_PARAMS_H
#define GENERATED_VORBIS_PARAMS_H

#include "params_common.h"

#define CODEC_ID "vorbis"
#define PARAMS_SCHEMA 0xaceab786u

typedef struct __attribute__((packed)) _PARAMS
{
  COMMON_PARAMS c;
  float vbr_quality;
  int32_t serial_no;
} PARAMS, *PPARAMS;

_Static_assert(sizeof(float) == 4 &&
               sizeof(PARAMS) == 20 &&
               offsetof(PARAMS, c) == 0 &&
               offsetof(PARAMS, vbr_quality) == 12 &&
               offsetof(PARAMS, serial_no) == 16, "vorbis PARAMS ABI");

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
