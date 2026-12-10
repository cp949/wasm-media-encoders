import { abortedError, EncoderError, throwIfAborted } from "../errors";
import type { WasmSource } from "../types";

/** 응답의 `Content-Type`에서 매개변수를 뺀 MIME. */
function essence(response: Response): string {
  return (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

async function fetchModule(url: string, signal: AbortSignal | undefined) {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (signal?.aborted) throw abortedError(signal);
    throw new EncoderError("wasm-load-failed", `Failed to fetch WASM: ${url}`, { cause: error });
  }
  // 404 본문(HTML 등)을 컴파일하면 원인과 무관한 컴파일 오류로 보인다.
  if (!response.ok) {
    throw new EncoderError(
      "wasm-load-failed",
      `Failed to fetch WASM: ${response.status} ${response.statusText} (${url})`,
    );
  }
  const type = essence(response);
  try {
    // compileStreaming은 Content-Type이 application/wasm이 아니면 거부한다. 서버가 잘못 설정한
    // MIME(application/octet-stream 등)에서도 바이트가 정상이면 읽을 수 있게 바이트 경로를 쓴다.
    if (type === "application/wasm" && typeof WebAssembly.compileStreaming === "function") {
      return await WebAssembly.compileStreaming(response);
    }
    return await WebAssembly.compile(await response.arrayBuffer());
  } catch (error) {
    if (signal?.aborted) throw abortedError(signal);
    throw new EncoderError(
      "wasm-load-failed",
      `Failed to compile WASM from ${url} (content-type: ${type || "none"})`,
      { cause: error },
    );
  }
}

/** WASM 원본을 컴파일된 모듈로 만든다. 호환성 판정은 `checkCompatibility`가 한다. */
export async function loadModule(
  source: WasmSource,
  signal?: AbortSignal,
): Promise<WebAssembly.Module> {
  throwIfAborted(signal);
  if (source instanceof WebAssembly.Module) return source;
  let module: WebAssembly.Module;
  if (typeof source === "string" || source instanceof URL) {
    module = await fetchModule(String(source), signal);
  } else {
    try {
      // SharedArrayBuffer 기반 view는 타입이 거부하지만 compile이 읽는 데는 문제가 없다.
      module = await WebAssembly.compile(source as BufferSource);
    } catch (error) {
      throw new EncoderError("wasm-load-failed", "Failed to compile WASM bytes", { cause: error });
    }
  }
  throwIfAborted(signal);
  return module;
}
