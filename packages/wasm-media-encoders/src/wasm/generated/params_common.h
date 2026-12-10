// 생성 파일. scripts/generate-codecs.mjs가 codecs.json에서 만든다. 직접 고치지 않는다.
#ifndef GENERATED_PARAMS_COMMON_H
#define GENERATED_PARAMS_COMMON_H

#include <stddef.h>
#include <stdint.h>

typedef struct __attribute__((packed)) _COMMON_PARAMS
{
  uint32_t channel_count;
  uint32_t sample_rate;
  uint32_t flags;
} COMMON_PARAMS, *PCOMMON_PARAMS;

_Static_assert(sizeof(COMMON_PARAMS) == 12 &&
               offsetof(COMMON_PARAMS, channel_count) == 0 &&
               offsetof(COMMON_PARAMS, sample_rate) == 4 &&
               offsetof(COMMON_PARAMS, flags) == 8, "COMMON_PARAMS ABI");

// COMMON_PARAMS.flags의 비트.
enum { PARAM_FLAG_NO_PATCHES = 1 };

#endif
