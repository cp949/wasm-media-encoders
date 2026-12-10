#include <vorbis/vorbisenc.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <emscripten.h>
#include "../abi.h"
#include "../generated/vorbis_params.h"
#include "../ogg_out.h"

#define DEFAULT_OGG_BUFFER_SIZE (1024 * 1024)
#define WROTE_BUFFER_STEP_SIZE (1024 * 64)
#define MIN(x, y) (((x) < (y)) ? (x) : (y))

typedef struct _CFG
{
  OGG_OUT out; // 첫 멤버여야 한다. enc_get_pcm과 enc_get_out_buf가 cfg를 그대로 받는다.
  vorbis_info vi;
  vorbis_dsp_state vd;
  vorbis_block vb;
} CFG, *PCFG;

_Static_assert(offsetof(CFG, out) == 0, "OGG_OUT must be the first member of CFG");

static bool write_blocks(PCFG cfg);

EMSCRIPTEN_KEEPALIVE
void enc_free(PCFG cfg)
{
  if (cfg)
  {
    vorbis_info_clear(&cfg->vi);
    vorbis_dsp_clear(&cfg->vd);
    vorbis_block_clear(&cfg->vb);
    ogg_out_free(&cfg->out);
    free(cfg);
  }
}

EMSCRIPTEN_KEEPALIVE
PCFG enc_init(PPARAMS params)
{
  PCFG cfg = NULL;

  if (params->c.channel_count < 1 || params->c.channel_count > 2)
  {
    goto Cleanup;
  }

  cfg = calloc(1, sizeof(CFG));
  if (!cfg)
  {
    goto Cleanup;
  }
  vorbis_info_init(&cfg->vi);
  if (vorbis_encode_init_vbr(&cfg->vi, params->c.channel_count, params->c.sample_rate, params->vbr_quality * 0.1) < 0)
  {
    goto Cleanup;
  }

  ogg_stream_init(&cfg->out.os, params->serial_no);
  vorbis_analysis_init(&cfg->vd, &cfg->vi);
  vorbis_block_init(&cfg->vd, &cfg->vb);

  if (!enc_buffers_init(&cfg->out.buffers, params->c.channel_count, WROTE_BUFFER_STEP_SIZE, DEFAULT_OGG_BUFFER_SIZE))
  {
    goto Cleanup;
  }
  {
    ogg_packet header;
    ogg_packet header_comm;
    ogg_packet header_code;
    vorbis_comment vc;
    vorbis_comment_init(&vc);
    vorbis_analysis_headerout(&cfg->vd, &vc, &header, &header_comm, &header_code);

    // According to https://xiph.org/vorbis/doc/Vorbis_I_spec.html#x1-132000A.2 the first packet
    // must be on its own page and audio data (after the third packet) must begin on a fresh page
    ogg_stream_packetin(&cfg->out.os, &header);
    if (!ogg_out_pages(&cfg->out, true))
    {
      goto Cleanup;
    }

    ogg_stream_packetin(&cfg->out.os, &header_comm);
    ogg_stream_packetin(&cfg->out.os, &header_code);
    if (!ogg_out_pages(&cfg->out, true))
    {
      goto Cleanup;
    }
  }

  return cfg;

Cleanup:
  enc_free(cfg);
  return NULL;
}

EMSCRIPTEN_KEEPALIVE
int enc_encode(PCFG cfg, unsigned int num_samples)
{
  if (cfg->out.failed)
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  unsigned int current_sample = 0;

  while (current_sample < num_samples)
  {
    unsigned int current_num_samples = MIN(WROTE_BUFFER_STEP_SIZE, num_samples - current_sample);
    float **vorbis_buffer = vorbis_analysis_buffer(&cfg->vd, current_num_samples);
    for (unsigned int i = 0; i < cfg->out.buffers.channel_count; ++i)
    {
      memmove(vorbis_buffer[i], cfg->out.buffers.pcm_ret[i] + current_sample, current_num_samples * sizeof(**vorbis_buffer));
    }

    // This function could allocate on order num_samples
    // of stack space in _preextrapolate_helper.
    vorbis_analysis_wrote(&cfg->vd, current_num_samples);
    if (!write_blocks(cfg))
    {
      return ENC_OUTPUT_ALLOCATION_FAILED;
    }
    current_sample += current_num_samples;
  }

  return ogg_out_take(&cfg->out);
}

EMSCRIPTEN_KEEPALIVE
int enc_flush(PCFG cfg)
{
  if (cfg->out.failed)
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  vorbis_analysis_wrote(&cfg->vd, 0);
  return write_blocks(cfg) ? (int)cfg->out.offset : ENC_OUTPUT_ALLOCATION_FAILED;
}

static bool write_blocks(PCFG cfg)
{
  ogg_packet packet;

  while (vorbis_analysis_blockout(&cfg->vd, &cfg->vb) == 1)
  {
    vorbis_analysis(&cfg->vb, &packet);
    ogg_stream_packetin(&cfg->out.os, &packet);
    if (!ogg_out_pages(&cfg->out, false))
    {
      return false;
    }
  }
  return true;
}
