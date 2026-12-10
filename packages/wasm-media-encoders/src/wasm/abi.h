#include <stdint.h>

// 파라미터 구조체(COMMON_PARAMS, PARAMS)와 codec_id, params_size, params_schema는
// generated/<코덱>_params.h가 codecs.json에서 만든다.

enum { ENC_OUTPUT_ALLOCATION_FAILED = -100 };

// ABI 2: codec_id() export를 필수로 추가했다. MIME은 코덱 사이에서 겹칠 수 있다.
// ABI 3: enc_patch_size()와 enc_get_patches()를 필수로 추가했다. finish() 뒤에 앞쪽 헤더를 덮어쓰는 패치를 전달한다.
// ABI 4: params_size()와 params_schema()를 필수로 추가해 JS가 로드 시점에 파라미터 배치를 검사한다.
//        COMMON_PARAMS에 flags를 더했다. mime_type() export는 없앴다.
EMSCRIPTEN_KEEPALIVE
uint32_t abi_version(void)
{
	return 4;
}

EMSCRIPTEN_KEEPALIVE
char *version(void)
{
	return NODE_PACKAGE_VERSION;
}
