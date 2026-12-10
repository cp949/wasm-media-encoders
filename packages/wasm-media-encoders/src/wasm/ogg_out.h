#include <ogg/ogg.h>
#include <stdbool.h>
#include <string.h>
#include "enc_buffers.h"

// Ogg 컨테이너로 출력하는 코덱(Vorbis, Opus)이 공유하는 페이지 출력.
// 코덱의 CFG는 첫 멤버로 OGG_OUT을 둔다. OGG_OUT의 첫 멤버가 ENC_BUFFERS이므로
// enc_get_pcm과 enc_get_out_buf가 cfg를 그대로 받는 조건이 유지된다.
typedef struct _OGG_OUT
{
	ENC_BUFFERS buffers;
	ogg_stream_state os;
	// out 버퍼에 쓴 바이트 수. enc_encode와 enc_flush가 이 값을 반환하고 비운다.
	unsigned int offset;
	// 출력 버퍼를 늘리지 못한 뒤에는 이미 꺼낸 페이지를 복구할 수 없어 출력을 중단한다.
	bool failed;
} OGG_OUT;

static void ogg_out_free(OGG_OUT *o)
{
	ogg_stream_clear(&o->os);
	enc_buffers_free(&o->buffers);
}

// 완성된 페이지를 모두 출력 버퍼에 붙인다. flush가 true면 덜 찬 페이지도 내보낸다.
static bool ogg_out_pages(OGG_OUT *o, bool flush)
{
	ogg_page page;

	while ((flush ? ogg_stream_flush(&o->os, &page) : ogg_stream_pageout(&o->os, &page)) != 0)
	{
		unsigned int page_size = page.header_len + page.body_len;
		if (!enc_out_reserve(&o->buffers, (double)o->offset + page_size))
		{
			o->failed = true;
			return false;
		}
		memcpy(o->buffers.out + o->offset, page.header, page.header_len);
		o->offset += page.header_len;
		memcpy(o->buffers.out + o->offset, page.body, page.body_len);
		o->offset += page.body_len;
	}
	return true;
}

// 지금까지 쓴 바이트 수를 반환하고 다음 호출을 위해 비운다.
static unsigned int ogg_out_take(OGG_OUT *o)
{
	unsigned int size = o->offset;
	o->offset = 0;
	return size;
}
