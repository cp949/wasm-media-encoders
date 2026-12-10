/// <reference lib="webworker" />

import { loaders } from "@cp949/wasm-media-encoders";
import { serveEncoder } from "@cp949/wasm-media-encoders/worker";

// 요청받은 코덱만 처음 쓸 때 로드한다.
serveEncoder(loaders);
