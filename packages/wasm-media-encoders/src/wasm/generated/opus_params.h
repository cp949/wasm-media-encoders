// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
#ifndef GENERATED_OPUS_PARAMS_H
#define GENERATED_OPUS_PARAMS_H

#include "params_common.h"

#define CODEC_ID "opus"
#define PARAMS_SCHEMA 0x827cbd64u

typedef struct __attribute__((packed)) _PARAMS
{
  COMMON_PARAMS c;
  uint32_t bitrate;
  uint32_t application;
  int32_t serial_no;
  uint32_t complexity;
  uint32_t bitrate_mode;
  uint32_t signal;
} PARAMS, *PPARAMS;

_Static_assert(sizeof(float) == 4 &&
               sizeof(PARAMS) == 36 &&
               offsetof(PARAMS, c) == 0 &&
               offsetof(PARAMS, bitrate) == 12 &&
               offsetof(PARAMS, application) == 16 &&
               offsetof(PARAMS, serial_no) == 20 &&
               offsetof(PARAMS, complexity) == 24 &&
               offsetof(PARAMS, bitrate_mode) == 28 &&
               offsetof(PARAMS, signal) == 32, "opus PARAMS ABI");

// PARAMS.application의 값. *_COUNT는 값의 개수이고 유효한 값은 *_COUNT 미만이다.
enum { APPLICATION_AUDIO = 0, APPLICATION_VOIP = 1, APPLICATION_COUNT = 2 };
// PARAMS.bitrate_mode의 값. *_COUNT는 값의 개수이고 유효한 값은 *_COUNT 미만이다.
enum { BITRATE_MODE_CVBR = 0, BITRATE_MODE_VBR = 1, BITRATE_MODE_CBR = 2, BITRATE_MODE_COUNT = 3 };
// PARAMS.signal의 값. *_COUNT는 값의 개수이고 유효한 값은 *_COUNT 미만이다.
enum { SIGNAL_AUTO = 0, SIGNAL_VOICE = 1, SIGNAL_MUSIC = 2, SIGNAL_COUNT = 3 };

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
