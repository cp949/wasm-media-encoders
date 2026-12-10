// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
#ifndef GENERATED_MP3_PARAMS_H
#define GENERATED_MP3_PARAMS_H

#include "params_common.h"

#define CODEC_ID "mp3"
#define PARAMS_SCHEMA 0xd20ad0a9u

typedef struct __attribute__((packed)) _PARAMS
{
  COMMON_PARAMS c;
  uint32_t bitrate;
  float vbr_quality;
  uint32_t out_sample_rate;
} PARAMS, *PPARAMS;

_Static_assert(sizeof(float) == 4 &&
               sizeof(PARAMS) == 24 &&
               offsetof(PARAMS, c) == 0 &&
               offsetof(PARAMS, bitrate) == 12 &&
               offsetof(PARAMS, vbr_quality) == 16 &&
               offsetof(PARAMS, out_sample_rate) == 20, "mp3 PARAMS ABI");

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
