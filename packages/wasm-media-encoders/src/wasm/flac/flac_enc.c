#include <FLAC/stream_encoder.h>
#include <limits.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <emscripten.h>
#include "../abi.h"
#include "../generated/flac_params.h"
#include "../enc_buffers.h"

// FLAC 네이티브 스트림 인코더. 입력은 float 샘플이고 고정 비트 깊이(16 또는 24)의 정수로 바꿔 인코딩한다.
// 출력 청크를 이미 내보냈으므로 finish()가 STREAMINFO(총 샘플 수, MD5, 최소·최대 프레임 크기)를
// 고쳐 쓰는 호출은 출력에 붙이지 않고 패치로 모은다(docs/design/03-post-finish-patches.md).

// libFLAC 1.5.0은 이 함수를 공개 헤더가 아닌 share/private.h에만 선언한다. 정적 라이브러리에는 들어 있으므로 직접 선언한다.
FLAC__bool FLAC__stream_encoder_set_do_md5(FLAC__StreamEncoder *encoder, FLAC__bool value);

#define DEFAULT_PCM_FRAME_COUNT 16384
#define DEFAULT_OUT_SIZE (64 * 1024)

typedef struct _CFG
{
  ENC_BUFFERS buffers; // 첫 멤버여야 한다. enc_get_pcm과 enc_get_out_buf가 cfg를 그대로 받는다.
  FLAC__StreamEncoder *enc;
  // 채널별 정수 샘플. libFLAC은 채널마다 배열 하나를 받는다.
  FLAC__int32 *ints;
  unsigned int ints_frames;
  unsigned int channel_count;
  unsigned int bits_per_sample;
  // 출력 버퍼에 쓴 바이트 수. enc_encode와 enc_flush가 이 값을 반환하고 비운다.
  unsigned int offset;
  // libFLAC의 가상 쓰기 위치와 지금까지 내보낸 총 바이트 수. pos < total이면 이미 내보낸 구간을 고쳐 쓰는 중이다.
  uint64_t pos;
  uint64_t total;
  // 출력 버퍼를 늘리지 못한 뒤에는 이미 꺼낸 프레임을 복구할 수 없어 출력을 중단한다.
  bool failed;
} CFG, *PCFG;

_Static_assert(offsetof(CFG, buffers) == 0, "ENC_BUFFERS must be the first member of CFG");

EMSCRIPTEN_KEEPALIVE
void enc_free(PCFG cfg)
{
  if (cfg)
  {
    if (cfg->enc)
    {
      FLAC__stream_encoder_delete(cfg->enc);
    }
    free(cfg->ints);
    enc_buffers_free(&cfg->buffers);
    free(cfg);
  }
}

static FLAC__StreamEncoderWriteStatus write_callback(const FLAC__StreamEncoder *enc, const FLAC__byte buffer[],
                                                     size_t bytes, uint32_t samples, uint32_t current_frame,
                                                     void *client_data)
{
  (void)enc;
  (void)samples;
  (void)current_frame;
  PCFG cfg = client_data;
  if (cfg->failed)
  {
    return FLAC__STREAM_ENCODER_WRITE_STATUS_FATAL_ERROR;
  }
  if (cfg->pos < cfg->total)
  {
    // seek 뒤의 쓰기는 이미 내보낸 구간 안에서만 허용하고 패치로 기록한다.
    if (bytes > cfg->total - cfg->pos || !enc_patch_add(&cfg->buffers, cfg->pos, buffer, bytes))
    {
      cfg->failed = true;
      return FLAC__STREAM_ENCODER_WRITE_STATUS_FATAL_ERROR;
    }
    cfg->pos += bytes;
    return FLAC__STREAM_ENCODER_WRITE_STATUS_OK;
  }
  if (!enc_out_reserve(&cfg->buffers, (double)cfg->offset + (double)bytes))
  {
    cfg->failed = true;
    return FLAC__STREAM_ENCODER_WRITE_STATUS_FATAL_ERROR;
  }
  memcpy(cfg->buffers.out + cfg->offset, buffer, bytes);
  cfg->offset += (unsigned int)bytes;
  cfg->total += bytes;
  cfg->pos = cfg->total;
  return FLAC__STREAM_ENCODER_WRITE_STATUS_OK;
}

static FLAC__StreamEncoderSeekStatus seek_callback(const FLAC__StreamEncoder *enc, FLAC__uint64 absolute_byte_offset,
                                                   void *client_data)
{
  (void)enc;
  PCFG cfg = client_data;
  // 아직 내보내지 않은 위치로는 옮길 수 없다. libFLAC은 이미 쓴 STREAMINFO만 고쳐 쓴다.
  if (absolute_byte_offset > cfg->total)
  {
    return FLAC__STREAM_ENCODER_SEEK_STATUS_ERROR;
  }
  cfg->pos = absolute_byte_offset;
  return FLAC__STREAM_ENCODER_SEEK_STATUS_OK;
}

// libFLAC은 write 콜백을 부르기 전의 위치로 STREAMINFO 블록의 위치를 기록한다.
static FLAC__StreamEncoderTellStatus tell_callback(const FLAC__StreamEncoder *enc, FLAC__uint64 *absolute_byte_offset,
                                                   void *client_data)
{
  (void)enc;
  PCFG cfg = client_data;
  *absolute_byte_offset = cfg->pos;
  return FLAC__STREAM_ENCODER_TELL_STATUS_OK;
}

EMSCRIPTEN_KEEPALIVE
PCFG enc_init(PPARAMS params)
{
  PCFG cfg = NULL;
  uint32_t channels = params->c.channel_count;
  uint32_t rate = params->c.sample_rate;
  const bool no_patches = (params->c.flags & PARAM_FLAG_NO_PATCHES) != 0;

  if (channels < 1 || channels > 2 || rate < 1 || rate > FLAC__MAX_SAMPLE_RATE ||
      (params->bits_per_sample != 16 && params->bits_per_sample != 24) ||
      params->compression_level > 8)
  {
    goto Cleanup;
  }

  cfg = calloc(1, sizeof(CFG));
  if (!cfg)
  {
    goto Cleanup;
  }
  cfg->channel_count = channels;
  cfg->bits_per_sample = params->bits_per_sample;
  if (!enc_buffers_init(&cfg->buffers, channels, DEFAULT_PCM_FRAME_COUNT, DEFAULT_OUT_SIZE))
  {
    goto Cleanup;
  }

  cfg->enc = FLAC__stream_encoder_new();
  if (!cfg->enc ||
      !FLAC__stream_encoder_set_channels(cfg->enc, channels) ||
      !FLAC__stream_encoder_set_bits_per_sample(cfg->enc, params->bits_per_sample) ||
      !FLAC__stream_encoder_set_sample_rate(cfg->enc, rate) ||
      !FLAC__stream_encoder_set_compression_level(cfg->enc, params->compression_level) ||
      // 패치를 쓸 수 없는 소비자(noPatches)에게 MD5는 쓰지 못할 값이라 계산하지 않는다(처리량 약 8~11%).
      !FLAC__stream_encoder_set_do_md5(cfg->enc, !no_patches) ||
      // 검증 디코더는 출력을 두 배로 느리게 한다. 라이브러리 테스트가 따로 디코딩해 확인한다.
      !FLAC__stream_encoder_set_verify(cfg->enc, false))
  {
    goto Cleanup;
  }
  // seek·tell 콜백이 없으면 libFLAC은 STREAMINFO를 고쳐 쓰지 않는다. 총 샘플 수와 MD5는 0(알 수 없음)으로 남는다.
  if (FLAC__stream_encoder_init_stream(cfg->enc, write_callback, no_patches ? NULL : seek_callback,
                                       no_patches ? NULL : tell_callback, NULL, cfg) !=
      FLAC__STREAM_ENCODER_INIT_STATUS_OK)
  {
    goto Cleanup;
  }
  return cfg;

Cleanup:
  enc_free(cfg);
  return NULL;
}

// float [-1, 1]을 비트 깊이에 맞는 정수로 바꾼다. 범위를 넘는 값은 최댓값·최솟값으로 자르고 NaN은 0으로 둔다.
// 디더링은 하지 않는다. 가장 가까운 정수로 반올림하되 0.5는 0에서 먼 쪽으로 보낸다.
static FLAC__int32 to_int(float x, float scale)
{
  if (x != x)
  {
    return 0;
  }
  float v = x * scale;
  if (v > scale - 1.0f)
  {
    v = scale - 1.0f;
  }
  else if (v < -scale)
  {
    v = -scale;
  }
  // 변환 전에 범위를 자르므로 trapping 변환 명령이 범위를 벗어나지 않는다.
  return (FLAC__int32)(v >= 0 ? v + 0.5f : v - 0.5f);
}

EMSCRIPTEN_KEEPALIVE
int enc_encode(PCFG cfg, unsigned int num_samples)
{
  if (cfg->failed)
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  const unsigned int channels = cfg->channel_count;
  if (num_samples > cfg->ints_frames)
  {
    if (num_samples > SIZE_MAX / sizeof(FLAC__int32) / channels)
    {
      return ENC_OUTPUT_ALLOCATION_FAILED;
    }
    FLAC__int32 *ints = realloc(cfg->ints, (size_t)num_samples * channels * sizeof(*ints));
    if (!ints)
    {
      return ENC_OUTPUT_ALLOCATION_FAILED;
    }
    cfg->ints = ints;
    cfg->ints_frames = num_samples;
  }

  const float scale = (float)(1u << (cfg->bits_per_sample - 1));
  const FLAC__int32 *planes[2];
  for (unsigned int c = 0; c < channels; ++c)
  {
    FLAC__int32 *plane = cfg->ints + (size_t)c * num_samples;
    const float *src = cfg->buffers.pcm_ret[c];
    for (unsigned int i = 0; i < num_samples; ++i)
    {
      plane[i] = to_int(src[i], scale);
    }
    planes[c] = plane;
  }
  if (num_samples > 0 &&
      !FLAC__stream_encoder_process(cfg->enc, planes, num_samples))
  {
    return cfg->failed ? ENC_OUTPUT_ALLOCATION_FAILED : -(int)FLAC__stream_encoder_get_state(cfg->enc) - 1;
  }
  unsigned int size = cfg->offset;
  cfg->offset = 0;
  return (int)size;
}

EMSCRIPTEN_KEEPALIVE
int enc_flush(PCFG cfg)
{
  if (cfg->failed)
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  if (!FLAC__stream_encoder_finish(cfg->enc))
  {
    return cfg->failed ? ENC_OUTPUT_ALLOCATION_FAILED : -(int)FLAC__stream_encoder_get_state(cfg->enc) - 1;
  }
  return (int)cfg->offset;
}
