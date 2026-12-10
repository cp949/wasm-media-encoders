// 브라우저 하한 검증과 성능 측정이 함께 쓰는 Chromium 실행 module.
// 정적 서버, 임시 프로필, CDP 연결의 수명을 한 호출 안에 묶는다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
};

// CDP 응답과 페이지 상태 대기에 같은 상한을 쓴다.
const timeoutMs = 30000;

/**
 * `action`이 참으로 평가되는 값을 반환할 때까지 50ms 간격으로 다시 호출한다.
 * 30초가 지나면 `name`을 담은 오류를 던진다.
 */
export async function waitFor(action, name) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await action();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`${name} 대기 시간이 초과되었습니다.`);
    await delay(50);
  }
}

function startServer(roots, route) {
  // 긴 접두사부터 비교해 "/library/"가 "/"보다 먼저 맞게 한다.
  const mounts = Object.entries(roots)
    .map(([prefix, dir]) => [prefix, resolve(dir)])
    .sort(([left], [right]) => right.length - left.length);

  const server = createServer(async (req, res) => {
    const { pathname: path, search } = new URL(req.url, "http://localhost");
    try {
      const custom = await route?.({ path, search });
      if (custom) {
        if (custom.type) res.setHeader("Content-Type", custom.type);
        res.writeHead(custom.status ?? 200).end(custom.body);
        return;
      }
      const mount = mounts.find(([prefix]) => path.startsWith(prefix));
      assert.ok(mount);
      const [prefix, dir] = mount;
      const entry = path.slice(prefix.length) || "index.html";
      const file = resolve(dir, entry.endsWith("/") ? entry + "index.html" : entry);
      assert.ok(file.startsWith(dir + "/"));
      const body = await readFile(file);
      res.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return server;
}

function connect(url, onEvent, describeFailure) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let nextId = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method) onEvent?.(message);
    pending.get(message.id)?.(message);
  });
  // 브라우저가 죽으면 남은 요청을 시간 초과까지 기다리지 않고 바로 실패시킨다.
  socket.addEventListener("close", () => {
    for (const settle of pending.values()) {
      settle({ error: { message: `CDP 연결이 닫혔습니다.${describeFailure()}` } });
    }
  });

  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} 응답 시간이 초과되었습니다.`));
      }, timeoutMs);
      pending.set(id, ({ result, error }) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (error) reject(new Error(`${method}: ${error.message}`));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  return once(socket, "open").then(() => ({ socket, send }));
}

/**
 * `CHROME_BIN`의 Chromium을 headless로 띄우고 `operation(page)`를 실행한다.
 * 끝나면 성공·실패와 관계없이 CDP 연결, 정적 서버, 브라우저, 임시 디렉터리를 정리한다.
 *
 * - `roots`: URL 접두사별 정적 파일 디렉터리. 예: `{ "/library/": 패키지, "/": 데모 dist }`
 * - `route({ path, search })`: 모든 요청마다 먼저 호출한다. `{ status?, type?, body }`를
 *   반환하면 그 응답을 쓰고, 값이 없으면 `roots`의 파일을 제공한다.
 * - `args`: 공통 인자 뒤에 붙일 Chromium 인자.
 * - `CHROME_MAJOR`가 있으면 실제 메이저 버전과 다를 때 실패한다.
 */
export async function withChromium({ roots, route, args = [] }, operation) {
  const chromium = process.env.CHROME_BIN;
  assert.ok(chromium, "CHROME_BIN에 검증할 Chromium 실행 파일을 지정하세요.");

  const tempDir = await mkdtemp(join(tmpdir(), "wasm-media-chromium-"));
  const profile = join(tempDir, "profile");
  await mkdir(profile);
  const server = startServer(roots, route);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = spawn(
    chromium,
    [
      "--headless",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      ...args,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  // 브라우저가 비정상 종료한 원인을 오류 메시지에 붙이기 위해 stderr 끝부분을 보관한다.
  let browserLog = "";
  let spawnError;
  browser.stderr.setEncoding("utf8").on("data", (chunk) => {
    browserLog = (browserLog + chunk).slice(-4000);
  });
  browser.on("error", (error) => {
    spawnError = error;
  });
  const exited = () =>
    spawnError !== undefined || browser.exitCode !== null || browser.signalCode !== null;
  const exitMark = "\n브라우저가 종료되었습니다";
  const describeFailure = () =>
    exited()
      ? `${exitMark}(${spawnError?.message ?? browser.signalCode ?? `exit ${browser.exitCode}`}).\n${browserLog}`
      : "";

  let tab;
  let browserSession;
  try {
    const port = await waitFor(async () => {
      if (exited()) throw new Error(`Chromium을 시작하지 못했습니다.${describeFailure()}`);
      const active = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
      return active.split("\n")[0];
    }, "DevTools");
    const debugOrigin = `http://127.0.0.1:${port}`;
    const metadata = await fetch(`${debugOrigin}/json/version`).then((res) => res.json());
    if (process.env.CHROME_MAJOR) {
      assert.equal(metadata.Browser.split("/")[1].split(".")[0], process.env.CHROME_MAJOR);
    }
    const tabs = await fetch(`${debugOrigin}/json/list`).then((res) => res.json());

    const exceptions = [];
    tab = await connect(
      tabs.find(({ type }) => type === "page").webSocketDebuggerUrl,
      ({ method, params }) => {
        if (method === "Runtime.exceptionThrown") {
          exceptions.push(
            params.exceptionDetails.exception?.description ?? params.exceptionDetails.text,
          );
        }
      },
      describeFailure,
    );
    browserSession = await connect(metadata.webSocketDebuggerUrl, undefined, describeFailure);
    await tab.send("Runtime.enable");
    await tab.send("Page.enable");

    async function evaluate(expression) {
      const result = await tab.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
        );
      }
      return result.result.value;
    }

    async function visit(path, readiness) {
      const loaded = await tab.send("Page.navigate", { url: origin + path });
      assert.equal(loaded.errorText, undefined);
      await waitFor(
        () => evaluate(`location.href === ${JSON.stringify(origin + path)} && (${readiness})`),
        path,
      );
    }

    return await operation({
      origin,
      product: metadata.Browser,
      // 다운로드와 임시 입력 파일을 둔다. 브라우저 종료 뒤 삭제한다.
      tempDir,
      // Runtime.exceptionThrown으로 받은 페이지 예외. 판정은 호출자가 한다.
      exceptions,
      evaluate,
      visit,
      send: tab.send,
      browserSend: browserSession.send,
    });
  } catch (error) {
    if (exited() && error instanceof Error && !error.message.includes(exitMark)) {
      error.message += describeFailure();
    }
    throw error;
  } finally {
    tab?.socket.close();
    browserSession?.socket.close();
    server.close();
    server.closeAllConnections();
    if (browser.pid && !exited()) {
      const closed = once(browser, "exit");
      browser.kill();
      await closed;
    }
    await rm(tempDir, { recursive: true, force: true });
  }
}
