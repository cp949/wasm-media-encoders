#include <lame/lame.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <emscripten.h>
#include "../abi.h"
#include "../generated/mp3_params.h"
#include "../enc_buffers.h"

// 30 seconds of audio at 48kHz
#define MP3_BUFFER_SIZE(num_samples) (1.25 * (num_samples) + 7200)
#define DEFAULT_MP3_SIZE MP3_BUFFER_SIZE(48000 * 30)
#define DEFAULT_PCM_FRAME_COUNT 128

typedef struct _CFG
{
  ENC_BUFFERS buffers; // 첫 멤버여야 한다. enc_get_pcm과 enc_get_out_buf가 cfg를 그대로 받는다.
  lame_global_flags *gfp;
} CFG, *PCFG;

_Static_assert(offsetof(CFG, buffers) == 0, "ENC_BUFFERS must be the first member of CFG");

EMSCRIPTEN_KEEPALIVE
void enc_free(PCFG cfg)
{
  if (cfg)
  {
    if (cfg->gfp)
    {
      lame_close(cfg->gfp);
    }
    enc_buffers_free(&cfg->buffers);
    free(cfg);
  }
}

EMSCRIPTEN_KEEPALIVE
PCFG enc_init(PPARAMS params)
{
  PCFG cfg = NULL;
  // 샘플레이트는 LAME에 int로 넘어간다. 0은 LAME이 기본값으로 바꿔 쓰므로 여기서 거부한다.
  // VBR 여부는 `vbr_quality >= 0`으로 판정한다. NaN은 VBR이 아니므로 bitrate가 0이면 둘 다 없는 경우로 거부된다.
  const bool is_vbr = params->vbr_quality >= 0;
  if (params->c.channel_count < 1 || params->c.channel_count > 2 ||
      params->c.sample_rate < 1 || params->c.sample_rate > 0x7fffffffu ||
      is_vbr == (params->bitrate != 0))
  {
    goto Cleanup;
  }

  cfg = calloc(1, sizeof(CFG));
  if (!cfg)
  {
    goto Cleanup;
  }
  if (!enc_buffers_init(&cfg->buffers, params->c.channel_count, DEFAULT_PCM_FRAME_COUNT, DEFAULT_MP3_SIZE))
  {
    goto Cleanup;
  }
  cfg->gfp = lame_init();
  if (!cfg->gfp)
  {
    goto Cleanup;
  }
  id3tag_init(cfg->gfp);
  lame_set_num_channels(cfg->gfp, params->c.channel_count);
  lame_set_in_samplerate(cfg->gfp, params->c.sample_rate);
  lame_set_out_samplerate(cfg->gfp, params->out_sample_rate);
  // 패치 가능(기본)이면 LAME이 첫 프레임 자리에 빈 태그 프레임을 넣고 enc_flush가 최종 태그를 패치로 돌려준다.
  // 패치를 쓸 수 없는 소비자(noPatches)에게는 빈 프레임을 내지 않도록 태그를 끈다.
  lame_set_bWriteVbrTag(cfg->gfp, (params->c.flags & PARAM_FLAG_NO_PATCHES) ? 0 : 1);
  if (params->vbr_quality >= 0)
  {
    lame_set_VBR(cfg->gfp, vbr_default);
    lame_set_VBR_quality(cfg->gfp, params->vbr_quality);
  }
  else
  {
    lame_set_VBR(cfg->gfp, vbr_off);
    lame_set_brate(cfg->gfp, params->bitrate);
  }
  lame_set_write_id3tag_automatic(cfg->gfp, 0);
  if (lame_init_params(cfg->gfp) < 0)
  {
    goto Cleanup;
  }

  return cfg;

Cleanup:
  enc_free(cfg);
  return NULL;
}

EMSCRIPTEN_KEEPALIVE
int enc_encode(PCFG cfg, unsigned int num_samples)
{
  if (!enc_out_reserve(&cfg->buffers, MP3_BUFFER_SIZE(num_samples)))
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  return lame_encode_buffer_ieee_float(cfg->gfp, cfg->buffers.pcm_ret[0], cfg->buffers.pcm_ret[1], num_samples, cfg->buffers.out, cfg->buffers.out_size);
}

EMSCRIPTEN_KEEPALIVE
int enc_flush(PCFG cfg)
{
  const int tail = lame_encode_flush(cfg->gfp, cfg->buffers.out, cfg->buffers.out_size);
  if (tail < 0)
  {
    return tail;
  }
  // lame_encode_flush 뒤에만 최종 Xing/Info 태그 프레임을 얻을 수 있다. 크기를 먼저 물어 버퍼를 맞춘다.
  // 이 프레임은 출력 맨 앞의 빈 태그 프레임(ID3v2를 쓰지 않으므로 offset 0)을 덮어쓴다.
  // 인코딩한 프레임이 없으면 태그가 없어 0을 반환한다.
  const size_t tag_size = lame_get_lametag_frame(cfg->gfp, NULL, 0);
  if (tag_size > 0)
  {
    unsigned char *tag = malloc(tag_size);
    if (!tag)
    {
      return ENC_OUTPUT_ALLOCATION_FAILED;
    }
    const bool added = lame_get_lametag_frame(cfg->gfp, tag, tag_size) == tag_size &&
                       enc_patch_add(&cfg->buffers, 0, tag, tag_size);
    free(tag);
    if (!added)
    {
      return ENC_OUTPUT_ALLOCATION_FAILED;
    }
  }
  return tail;
}
