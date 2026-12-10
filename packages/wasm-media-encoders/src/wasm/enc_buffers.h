#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// 코덱 C 래퍼가 공유하는 PCM 입력 버퍼와 출력 버퍼.
// 각 코덱의 CFG 구조체는 첫 멤버로 ENC_BUFFERS를 두고, JS가 넘기는 cfg 포인터가
// 곧 ENC_BUFFERS 포인터가 되게 한다. 그래서 enc_get_pcm과 enc_get_out_buf는 여기서 한 번만 정의한다.
//
// 두 버퍼 모두 줄어들지 않는다. 호출자(JS의 WASM 코덱)는 한 번에 넣는 PCM을
// maxPcmBlockFrames 이하로 나눠, 이 버퍼가 입력 길이만큼 커지지 않게 한다.

typedef struct _ENC_BUFFERS
{
	// 채널별 연속 구간으로 배치한다. pcm_ret[i]는 i번째 채널의 시작이다.
	float *pcm;
	float *pcm_ret[2];
	unsigned int pcm_frames;
	unsigned int channel_count;
	// 코덱이 인코딩 결과를 쓰는 바이트 버퍼.
	unsigned char *out;
	unsigned int out_size;
	// enc_flush가 만든 패치 블롭. 코덱은 enc_flush 안에서만 패치를 더한다.
	// 형식은 [offset: u32 LE][length: u32 LE][length 바이트]의 반복이다(docs/design/03-post-finish-patches.md).
	unsigned char *patch;
	unsigned int patch_size;
} ENC_BUFFERS;

// 채널당 frames 프레임을 담도록 PCM 버퍼를 늘린다. 이미 충분하면 아무것도 하지 않는다.
static bool enc_pcm_reserve(ENC_BUFFERS *b, unsigned int frames)
{
	if (frames <= b->pcm_frames)
	{
		return true;
	}
	if (frames > SIZE_MAX / sizeof(*b->pcm) / b->channel_count)
	{
		return false;
	}
	float *pcm = realloc(b->pcm, (size_t)frames * b->channel_count * sizeof(*pcm));
	if (!pcm)
	{
		return false;
	}
	b->pcm = pcm;
	b->pcm_frames = frames;
	for (unsigned int i = 0; i < 2; ++i)
	{
		// 쓰지 않는 채널 항목은 첫 채널을 가리켜 NULL을 넘기지 않게 한다.
		b->pcm_ret[i] = i < b->channel_count ? pcm + (size_t)i * frames : pcm;
	}
	return true;
}

// 출력 버퍼를 required 바이트 이상으로 늘린다. 2배씩 키우고 INT_MAX에서 멈춘다.
// 인코딩 함수의 반환값이 int라서 INT_MAX를 넘는 크기는 만들지 않는다.
static bool enc_out_reserve(ENC_BUFFERS *b, double required)
{
	if (required > INT_MAX)
	{
		return false;
	}
	if (required <= b->out_size)
	{
		return true;
	}
	// 처음 할당은 요청한 크기 그대로, 이후에는 2배씩 키운다.
	unsigned int capacity = b->out_size;
	if (capacity == 0)
	{
		capacity = (unsigned int)required;
		if (capacity < required)
		{
			capacity++;
		}
	}
	while (required > capacity)
	{
		capacity = capacity <= INT_MAX / 2 ? capacity * 2 : INT_MAX;
	}
	unsigned char *out = realloc(b->out, capacity);
	if (!out)
	{
		return false;
	}
	b->out = out;
	b->out_size = capacity;
	return true;
}

// channel_count를 설정하고 두 버퍼를 처음 크기로 만든다. 실패하면 false를 반환하며,
// 일부만 할당됐을 수 있으므로 호출자는 enc_buffers_free를 호출해야 한다.
static bool enc_buffers_init(ENC_BUFFERS *b, unsigned int channel_count,
                             unsigned int initial_pcm_frames, unsigned int initial_out_size)
{
	b->channel_count = channel_count;
	b->patch = NULL;
	b->patch_size = 0;
	return enc_pcm_reserve(b, initial_pcm_frames) && enc_out_reserve(b, initial_out_size);
}

// 패치 블롭 끝에 패치 하나를 더한다. offset과 length는 u32 범위여야 하고, 블롭 전체가 INT_MAX를
// 넘지 않아야 한다(enc_patch_size가 int를 반환한다). 실패하면 false를 반환하고 블롭은 그대로다.
// 패치가 없는 코덱에서는 쓰이지 않는다.
__attribute__((unused))
static bool enc_patch_add(ENC_BUFFERS *b, uint64_t offset, const unsigned char *bytes, size_t length)
{
	if (offset > UINT32_MAX || length > UINT32_MAX || length > (size_t)INT_MAX - 8 - b->patch_size)
	{
		return false;
	}
	const size_t required = (size_t)b->patch_size + 8 + length;
	unsigned char *patch = realloc(b->patch, required);
	if (!patch)
	{
		return false;
	}
	unsigned char *at = patch + b->patch_size;
	for (unsigned int i = 0; i < 4; ++i)
	{
		at[i] = (unsigned char)(offset >> (8 * i));
		at[4 + i] = (unsigned char)((uint32_t)length >> (8 * i));
	}
	memcpy(at + 8, bytes, length);
	b->patch = patch;
	b->patch_size = (unsigned int)required;
	return true;
}

static void enc_buffers_free(ENC_BUFFERS *b)
{
	free(b->pcm);
	free(b->out);
	free(b->patch);
}

EMSCRIPTEN_KEEPALIVE
float **enc_get_pcm(ENC_BUFFERS *b, unsigned int num_samples)
{
	return enc_pcm_reserve(b, num_samples) ? b->pcm_ret : NULL;
}

EMSCRIPTEN_KEEPALIVE
unsigned char *enc_get_out_buf(ENC_BUFFERS *b)
{
	return b->out;
}

// enc_flush가 끝난 뒤 패치 블롭의 바이트 수. 패치가 없는 코덱은 0이다.
EMSCRIPTEN_KEEPALIVE
int enc_patch_size(ENC_BUFFERS *b)
{
	return (int)b->patch_size;
}

// JS는 enc_flush 직후 이 블롭을 복사한다. 포인터는 다음 enc_flush나 enc_free 전까지만 유효하다.
EMSCRIPTEN_KEEPALIVE
unsigned char *enc_get_patches(ENC_BUFFERS *b)
{
	return b->patch;
}
