FROM docker.io/library/node:22.24.0-bookworm AS node

# 외부 디코더 검사(`pnpm test:decoder`)의 기준 FFmpeg. 허용 오차와 docs/design의 측정이 7.0.2 기준이다.
# 정적 빌드(GPLv3)는 이 개발 이미지에서만 실행하며 npm 패키지에는 들어가지 않는다.
# 체크섬은 johnvansickle.com이 배포하는 7.0.2 아카이브를 받아 계산한 값이다. 버전을 올리면 두 값을 함께 바꾼다.
FROM docker.io/library/node:22.24.0-bookworm AS ffmpeg
ARG FFMPEG_VERSION=7.0.2
ARG FFMPEG_SHA256_AMD64=abda8d77ce8309141f83ab8edf0596834087c52467f6badf376a6a2a4c87cf67
ARG FFMPEG_SHA256_ARM64=f4149bb2b0784e30e99bdda85471c9b5930d3402014e934a5098b41d0f7201b1
RUN set -eu; \
    case "$(uname -m)" in \
      x86_64) arch=amd64; sha256="$FFMPEG_SHA256_AMD64" ;; \
      aarch64) arch=arm64; sha256="$FFMPEG_SHA256_ARM64" ;; \
      *) echo "지원하지 않는 아키텍처: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    archive="ffmpeg-${FFMPEG_VERSION}-${arch}-static.tar.xz"; \
    curl -fsSL -o "/tmp/$archive" "https://johnvansickle.com/ffmpeg/releases/$archive"; \
    echo "$sha256  /tmp/$archive" | sha256sum -c -; \
    mkdir /opt/ffmpeg; \
    tar -xJf "/tmp/$archive" -C /opt/ffmpeg --strip-components=1 \
      "ffmpeg-${FFMPEG_VERSION}-${arch}-static/ffmpeg" \
      "ffmpeg-${FFMPEG_VERSION}-${arch}-static/ffprobe" \
      "ffmpeg-${FFMPEG_VERSION}-${arch}-static/GPLv3.txt"

FROM docker.io/emscripten/emsdk:4.0.23

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=ffmpeg /opt/ffmpeg/ffmpeg /opt/ffmpeg/ffprobe /usr/local/bin/
COPY --from=ffmpeg /opt/ffmpeg/GPLv3.txt /usr/local/share/licenses/ffmpeg/GPLv3.txt
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && npm install --global --prefix /usr/local pnpm@12.28.0
ENV PATH="/usr/local/bin:${PATH}"
WORKDIR /workspace
