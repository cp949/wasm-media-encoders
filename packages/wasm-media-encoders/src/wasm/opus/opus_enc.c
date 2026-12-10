#include <opus/opus.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <emscripten.h>
#include "../abi.h"
#include "../generated/opus_params.h"
#include "../ogg_out.h"
#include "speex_resampler.h"

// Ogg Opus(RFC 7845) 인코더. 프레임은 20ms 고정이다.
// libopus는 8/12/16/24/48 kHz만 받는다. 이 샘플레이트의 입력은 그대로 인코딩하고,
// 8~192 kHz의 다른 입력은 래퍼가 48 kHz로 리샘플링한 뒤 인코딩한다.
// 입력 길이는 프레임 크기의 배수가 아니므로 래퍼가 프레임 하나가 찰 때까지 샘플을 모아 둔다.

#define DEFAULT_PCM_FRAME_COUNT 16384
#define DEFAULT_OUT_SIZE (64 * 1024)
// libopus가 권장하는 패킷 최대 크기.
#define MAX_PACKET_BYTES 4000
// Ogg Opus의 granule position은 입력 샘플레이트와 무관하게 48 kHz 기준이다.
#define GRANULE_RATE 48000
// libopus가 받지 않는 입력 샘플레이트의 허용 범위.
#define MIN_RESAMPLE_RATE 8000
#define MAX_RESAMPLE_RATE 192000
// 리샘플러 품질(0~10). 5는 opusenc이 쓰는 값으로 알려져 있고 비용과 대역 사이의 절충이다.
#define RESAMPLER_QUALITY 5
// 리샘플러 출력 버퍼의 채널당 프레임 수. 입력이 크면 이 크기로 나눠 처리한다.
#define RESAMPLE_BLOCK_FRAMES 4096
// 리샘플러를 비울 때 한 번에 넣는 0 샘플 수(입력 샘플레이트 기준).
#define RESAMPLE_DRAIN_FRAMES 1024
// 비우기 반복 횟수의 상한. 필터 지연이 이 값 안에 비워지지 않으면 오류다.
#define RESAMPLE_DRAIN_LIMIT 64

enum { ENC_RESAMPLE_FAILED = -101 };

typedef struct _CFG
{
  OGG_OUT out; // 첫 멤버여야 한다. enc_get_pcm과 enc_get_out_buf가 cfg를 그대로 받는다.
  OpusEncoder *enc;
  // 프레임 하나를 채널 교차(interleaved)로 모아 두는 버퍼. libopus가 이 배치를 요구한다.
  float *stage;
  unsigned int channel_count;
  // 사용자가 넘긴 입력 샘플레이트. libopus에 주는 코딩 샘플레이트는 입력이 지원 값이면 같고, 아니면 48 kHz다.
  unsigned int input_rate;
  unsigned int coding_rate;
  // 채널당 프레임 크기(코딩 샘플레이트 기준 20ms)와, 코딩 샘플 하나가 48 kHz에서 차지하는 배수.
  unsigned int frame_size;
  unsigned int granule_ratio;
  unsigned int staged;
  // 디코더가 앞에서 버려야 하는 48 kHz 샘플 수(인코더 lookahead).
  unsigned int pre_skip;
  // 인코더에 넣은 코딩 샘플레이트 기준 프레임 수. 리샘플링하면 리샘플러 출력 프레임 수다.
  uint64_t input_frames;
  // 입력 샘플레이트 기준으로 받은 프레임 수. 리샘플링할 때만 쓴다.
  uint64_t source_frames;
  // NULL이면 입력을 그대로 인코딩한다. 채널별 리샘플 출력은 resampled에 둔다.
  SpeexResamplerState *resampler;
  float *resampled[2];
  uint64_t packets;
  int64_t packetno;
  unsigned char packet[MAX_PACKET_BYTES];
} CFG, *PCFG;

_Static_assert(offsetof(CFG, out) == 0, "OGG_OUT must be the first member of CFG");

#define MAX_COMPLEXITY 10

EMSCRIPTEN_KEEPALIVE
void enc_free(PCFG cfg)
{
  if (cfg)
  {
    if (cfg->enc)
    {
      opus_encoder_destroy(cfg->enc);
    }
    if (cfg->resampler)
    {
      speex_resampler_destroy(cfg->resampler);
    }
    free(cfg->resampled[0]);
    free(cfg->stage);
    ogg_out_free(&cfg->out);
    free(cfg);
  }
}

static bool is_opus_rate(uint32_t rate)
{
  return rate == 8000 || rate == 12000 || rate == 16000 || rate == 24000 || rate == 48000;
}

// enum 값 → libopus 상수. 값은 codecs.json이 정하고 이 대응만 손으로 쓴다.
// codecs.json에 값을 추가하고 여기에 case를 빠뜨리면 기본값으로 넘어가지 않고 enc_init이 실패한다.
// 모든 enum 값이 초기화에 성공하는지는 wasm-defensive 테스트가 생성된 enums로 확인한다.
static bool opus_application_of(uint32_t value, opus_int32 *out)
{
  switch (value)
  {
  case APPLICATION_AUDIO:
    *out = OPUS_APPLICATION_AUDIO;
    return true;
  case APPLICATION_VOIP:
    *out = OPUS_APPLICATION_VOIP;
    return true;
  default:
    return false;
  }
}

static bool opus_signal_of(uint32_t value, opus_int32 *out)
{
  switch (value)
  {
  case SIGNAL_AUTO:
    *out = OPUS_AUTO;
    return true;
  case SIGNAL_VOICE:
    *out = OPUS_SIGNAL_VOICE;
    return true;
  case SIGNAL_MUSIC:
    *out = OPUS_SIGNAL_MUSIC;
    return true;
  default:
    return false;
  }
}

// 비트레이트 모드 → libopus의 VBR 여부와 제약 여부.
static bool opus_bitrate_mode_of(uint32_t value, bool *vbr, bool *constrained)
{
  switch (value)
  {
  case BITRATE_MODE_CVBR:
    *vbr = true;
    *constrained = true;
    return true;
  case BITRATE_MODE_VBR:
    *vbr = true;
    *constrained = false;
    return true;
  case BITRATE_MODE_CBR:
    *vbr = false;
    *constrained = false;
    return true;
  default:
    return false;
  }
}

static void put_u16(unsigned char *p, unsigned int v)
{
  p[0] = v & 0xff;
  p[1] = (v >> 8) & 0xff;
}

static void put_u32(unsigned char *p, uint32_t v)
{
  put_u16(p, v & 0xffff);
  put_u16(p + 2, v >> 16);
}

static void packet_in(PCFG cfg, unsigned char *data, long bytes, bool bos, bool eos, int64_t granulepos)
{
  ogg_packet packet;
  packet.packet = data;
  packet.bytes = bytes;
  packet.b_o_s = bos;
  packet.e_o_s = eos;
  packet.granulepos = granulepos;
  packet.packetno = cfg->packetno++;
  ogg_stream_packetin(&cfg->out.os, &packet);
}

// OpusHead와 OpusTags를 쓴다. OpusHead는 단독 페이지, 오디오는 새 페이지에서 시작해야 한다.
static bool write_headers(PCFG cfg, uint32_t input_sample_rate)
{
  unsigned char head[19];
  memcpy(head, "OpusHead", 8);
  head[8] = 1;
  head[9] = (unsigned char)cfg->channel_count;
  put_u16(head + 10, cfg->pre_skip);
  put_u32(head + 12, input_sample_rate);
  put_u16(head + 16, 0);
  head[18] = 0;
  packet_in(cfg, head, sizeof(head), true, false, 0);
  if (!ogg_out_pages(&cfg->out, true))
  {
    return false;
  }

  const char *vendor = opus_get_version_string();
  size_t vendor_length = strlen(vendor);
  unsigned char tags[8 + 4 + 128 + 4];
  if (vendor_length > 128)
  {
    vendor_length = 128;
  }
  memcpy(tags, "OpusTags", 8);
  put_u32(tags + 8, (uint32_t)vendor_length);
  memcpy(tags + 12, vendor, vendor_length);
  put_u32(tags + 12 + vendor_length, 0);
  packet_in(cfg, tags, 12 + vendor_length + 4, false, false, 0);
  return ogg_out_pages(&cfg->out, true);
}

EMSCRIPTEN_KEEPALIVE
PCFG enc_init(PPARAMS params)
{
  PCFG cfg = NULL;
  uint32_t channels = params->c.channel_count;
  uint32_t rate = params->c.sample_rate;
  int error = OPUS_OK;

  if (channels < 1 || channels > 2 ||
      rate < MIN_RESAMPLE_RATE || rate > MAX_RESAMPLE_RATE ||
      params->application >= APPLICATION_COUNT)
  {
    goto Cleanup;
  }
  opus_int32 application = 0;
  if (!opus_application_of(params->application, &application))
  {
    goto Cleanup;
  }

  cfg = calloc(1, sizeof(CFG));
  if (!cfg)
  {
    goto Cleanup;
  }
  cfg->channel_count = channels;
  cfg->input_rate = rate;
  cfg->coding_rate = is_opus_rate(rate) ? rate : GRANULE_RATE;
  cfg->frame_size = cfg->coding_rate / 50;
  cfg->granule_ratio = GRANULE_RATE / cfg->coding_rate;

  cfg->stage = malloc((size_t)cfg->frame_size * channels * sizeof(*cfg->stage));
  if (!cfg->stage ||
      !enc_buffers_init(&cfg->out.buffers, channels, DEFAULT_PCM_FRAME_COUNT, DEFAULT_OUT_SIZE))
  {
    goto Cleanup;
  }

  if (cfg->coding_rate != rate)
  {
    int resampler_error = RESAMPLER_ERR_SUCCESS;
    cfg->resampler = speex_resampler_init(channels, rate, cfg->coding_rate, RESAMPLER_QUALITY, &resampler_error);
    cfg->resampled[0] = malloc((size_t)RESAMPLE_BLOCK_FRAMES * channels * sizeof(float));
    if (!cfg->resampler || resampler_error != RESAMPLER_ERR_SUCCESS || !cfg->resampled[0])
    {
      goto Cleanup;
    }
    cfg->resampled[1] = cfg->resampled[0] + (channels == 2 ? RESAMPLE_BLOCK_FRAMES : 0);
    // 필터 지연만큼 앞쪽이 0으로 채워진 출력이 나오지 않도록, 첫 출력이 첫 입력과 정렬되게 한다.
    speex_resampler_skip_zeros(cfg->resampler);
  }

  cfg->enc = opus_encoder_create(cfg->coding_rate, channels,
                                 application, &error);
  if (error != OPUS_OK || !cfg->enc)
  {
    cfg->enc = NULL;
    goto Cleanup;
  }
  if (params->bitrate != 0 && opus_encoder_ctl(cfg->enc, OPUS_SET_BITRATE((opus_int32)params->bitrate)) != OPUS_OK)
  {
    goto Cleanup;
  }
  // 모든 값은 JS가 검증하지만 C도 범위를 확인한다. 범위 밖이면 초기화를 실패시킨다.
  // enum 상한은 생성된 *_COUNT를 쓴다. 값 추가는 codecs.json에서만 한다.
  if (params->complexity > MAX_COMPLEXITY || params->bitrate_mode >= BITRATE_MODE_COUNT || params->signal >= SIGNAL_COUNT)
  {
    goto Cleanup;
  }
  opus_int32 signal = 0;
  bool vbr = false;
  bool constrained = false;
  if (!opus_signal_of(params->signal, &signal) ||
      !opus_bitrate_mode_of(params->bitrate_mode, &vbr, &constrained))
  {
    goto Cleanup;
  }
  if (opus_encoder_ctl(cfg->enc, OPUS_SET_COMPLEXITY((opus_int32)params->complexity)) != OPUS_OK ||
      opus_encoder_ctl(cfg->enc, OPUS_SET_VBR(vbr)) != OPUS_OK ||
      opus_encoder_ctl(cfg->enc, OPUS_SET_VBR_CONSTRAINT(constrained)) != OPUS_OK ||
      opus_encoder_ctl(cfg->enc, OPUS_SET_SIGNAL(signal)) != OPUS_OK)
  {
    goto Cleanup;
  }
  opus_int32 lookahead = 0;
  if (opus_encoder_ctl(cfg->enc, OPUS_GET_LOOKAHEAD(&lookahead)) != OPUS_OK || lookahead < 0)
  {
    goto Cleanup;
  }
  cfg->pre_skip = (unsigned int)lookahead * cfg->granule_ratio;

  ogg_stream_init(&cfg->out.os, params->serial_no);
  if (!write_headers(cfg, rate))
  {
    goto Cleanup;
  }
  return cfg;

Cleanup:
  enc_free(cfg);
  return NULL;
}

// 모아 둔 프레임 하나를 인코딩해 Ogg 패킷으로 넣는다. 반환값이 음수면 libopus 오류 코드다.
static int encode_frame(PCFG cfg, bool last, int64_t granulepos)
{
  int bytes = opus_encode_float(cfg->enc, cfg->stage, (int)cfg->frame_size, cfg->packet, MAX_PACKET_BYTES);
  if (bytes < 0)
  {
    return bytes;
  }
  cfg->packets++;
  cfg->staged = 0;
  packet_in(cfg, cfg->packet, bytes, false, last, granulepos);
  return bytes;
}

// 코딩 샘플레이트 기준 프레임 n개(채널별 planes)를 프레임 버퍼에 모으고, 한 프레임이 차면 인코딩한다.
// 반환값이 음수면 libopus 오류 코드 또는 ENC_OUTPUT_ALLOCATION_FAILED다.
static int push_frames(PCFG cfg, const float *const *planes, unsigned int n)
{
  const unsigned int channels = cfg->channel_count;
  for (unsigned int frame = 0; frame < n; ++frame)
  {
    float *slot = cfg->stage + (size_t)cfg->staged * channels;
    for (unsigned int c = 0; c < channels; ++c)
    {
      slot[c] = planes[c][frame];
    }
    if (++cfg->staged == cfg->frame_size)
    {
      int bytes = encode_frame(cfg, false, (int64_t)(cfg->packets + 1) * cfg->frame_size * cfg->granule_ratio);
      if (bytes < 0)
      {
        return bytes;
      }
      if (!ogg_out_pages(&cfg->out, false))
      {
        return ENC_OUTPUT_ALLOCATION_FAILED;
      }
    }
  }
  cfg->input_frames += n;
  return 0;
}

// 지금까지 받은 입력이 코딩 샘플레이트에서 차지하는 프레임 수(가장 가까운 정수로 반올림).
// 디코더가 내는 총 프레임 수이며, 리샘플러가 이보다 더 내보낸 프레임은 버린다.
static uint64_t expected_frames(PCFG cfg)
{
  return (cfg->source_frames * cfg->coding_rate + cfg->input_rate / 2) / cfg->input_rate;
}

// 입력 n프레임(in이 NULL이면 0 샘플)을 리샘플링해 인코더에 넣는다. 반환값이 음수면 오류다.
static int resample_and_push(PCFG cfg, const float *const *in, unsigned int n)
{
  const unsigned int channels = cfg->channel_count;
  const uint64_t limit = expected_frames(cfg);
  unsigned int done = 0;

  while (done < n)
  {
    spx_uint32_t consumed = 0;
    spx_uint32_t produced = 0;
    for (unsigned int c = 0; c < channels; ++c)
    {
      spx_uint32_t in_len = n - done;
      spx_uint32_t out_len = RESAMPLE_BLOCK_FRAMES;
      if (speex_resampler_process_float(cfg->resampler, c, in ? in[c] + done : NULL, &in_len,
                                        cfg->resampled[c], &out_len) != RESAMPLER_ERR_SUCCESS)
      {
        return ENC_RESAMPLE_FAILED;
      }
      // 채널의 상태와 길이가 같으므로 소비량과 생산량도 같아야 한다.
      if (c == 0)
      {
        consumed = in_len;
        produced = out_len;
      }
      else if (in_len != consumed || out_len != produced)
      {
        return ENC_RESAMPLE_FAILED;
      }
    }
    if (consumed == 0 && produced == 0)
    {
      return ENC_RESAMPLE_FAILED;
    }
    done += consumed;
    uint64_t room = limit > cfg->input_frames ? limit - cfg->input_frames : 0;
    unsigned int accepted = produced < room ? produced : (unsigned int)room;
    if (accepted > 0)
    {
      int status = push_frames(cfg, (const float *const *)cfg->resampled, accepted);
      if (status < 0)
      {
        return status;
      }
    }
  }
  return 0;
}

EMSCRIPTEN_KEEPALIVE
int enc_encode(PCFG cfg, unsigned int num_samples)
{
  if (cfg->out.failed)
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  const float *const *pcm = (const float *const *)cfg->out.buffers.pcm_ret;
  int status;
  if (cfg->resampler)
  {
    cfg->source_frames += num_samples;
    status = resample_and_push(cfg, pcm, num_samples);
  }
  else
  {
    status = push_frames(cfg, pcm, num_samples);
  }
  if (status < 0)
  {
    return status;
  }
  return (int)ogg_out_take(&cfg->out);
}

EMSCRIPTEN_KEEPALIVE
int enc_flush(PCFG cfg)
{
  if (cfg->out.failed)
  {
    return ENC_OUTPUT_ALLOCATION_FAILED;
  }
  if (cfg->resampler)
  {
    // 리샘플러 안에 남은 꼬리를 0 입력으로 밀어내, 입력 길이에 해당하는 프레임이 모두 인코더에 들어가게 한다.
    const uint64_t target = expected_frames(cfg);
    for (unsigned int round = 0; cfg->input_frames < target; ++round)
    {
      if (round == RESAMPLE_DRAIN_LIMIT)
      {
        return ENC_RESAMPLE_FAILED;
      }
      int status = resample_and_push(cfg, NULL, RESAMPLE_DRAIN_FRAMES);
      if (status < 0)
      {
        return status;
      }
    }
  }
  // 디코더가 pre_skip 뒤부터 입력 길이만큼만 내도록 마지막 패킷의 granule position을 정확히 적는다.
  // 인코더 지연 때문에 입력을 모두 내보내려면 0으로 채운 프레임이 더 필요할 수 있다.
  const uint64_t frame_granules = (uint64_t)cfg->frame_size * cfg->granule_ratio;
  const uint64_t end = cfg->pre_skip + cfg->input_frames * cfg->granule_ratio;
  const uint64_t required = (end + frame_granules - 1) / frame_granules;
  bool last;
  do
  {
    memset(cfg->stage + (size_t)cfg->staged * cfg->channel_count, 0,
           (size_t)(cfg->frame_size - cfg->staged) * cfg->channel_count * sizeof(*cfg->stage));
    last = cfg->packets + 1 >= required;
    int bytes = encode_frame(cfg, last, last ? (int64_t)end : (int64_t)((cfg->packets + 1) * frame_granules));
    if (bytes < 0)
    {
      return bytes;
    }
  } while (!last);

  return ogg_out_pages(&cfg->out, true) ? (int)cfg->out.offset : ENC_OUTPUT_ALLOCATION_FAILED;
}
